// What lists and dictionaries of modules hold, and which one each path runs: the case of the first outside user, whose
// heads were drawn as one block that never opened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractFacts } from '../src/read/facts.mjs';
import { buildGraph } from '../src/map/resolve.mjs';
import { chooseEntry, flowMap } from '../src/map/select.mjs';
import { validateGraph } from '../src/canvas/graph.js';

const sources = {
  'model/heads.py': `from torch import nn

class PSDHead(nn.Module):
    def forward(self, bev):
        return clean(bev)

class PSDDecoderHead(nn.Module):
    def forward(self, bev, cams, luts):
        return clean(bev)

class MotionHead(nn.Module):
    def forward(self, bev, prev):
        return clean(bev)

class BaseOccupancy(nn.Module):
    pass

class RayHead(BaseOccupancy):
    def forward(self, bev, angles):
        return clean(bev)

class PlainHead(BaseOccupancy):
    def forward(self, bev):
        return clean(bev)

def clean(value):
    total = value
    total = total + 1
    total = total * 2
    return total
`,
  'model/registry.py': `from model.heads import PSDHead, MotionHead, PlainHead

HEADS = {"psd": PSDHead, "motion": MotionHead, "plain": PlainHead, "plain_again": PlainHead}

def build_head(cfg):
    return HEADS[cfg.type](cfg.dim)
`,
  'model/former.py': `from torch import nn
from model.heads import PSDHead, PSDDecoderHead, MotionHead, RayHead, PlainHead, BaseOccupancy
from model.registry import build_head

SECRET = "hunter"

def get_bev_to_parking_cameras_luts(images, backbone, heads):
    total = images
    total = total + backbone
    return total + heads

class Former(nn.Module):
    def __init__(self, dim, decoder):
        super().__init__()
        self.heads = nn.ModuleDict({
            "psd": PSDDecoderHead(dim) if decoder else PSDHead(dim),
            "motion": MotionHead(dim),
            "ray": RayHead(dim),
            "plain": PlainHead(dim),
        })

    def run_heads(self, bev, cams, prev, luts, angles):
        outputs = {}
        for name, head in self.heads.items():
            if name == "psd":
                if isinstance(head, PSDDecoderHead):
                    outputs[name] = head(bev, cams, luts)
                else:
                    outputs[name] = head(bev)
            elif name == "motion":
                outputs[name] = head(bev, prev)
            elif isinstance(head, RayHead):
                outputs[name] = head(bev, angles)
            else:
                outputs[name] = head(bev)
        return outputs

    def occupancy_only(self, bev):
        out = []
        for head in self.heads.values():
            if not isinstance(head, BaseOccupancy):
                continue
            out.append(head(bev))
        return out

    def forward(self, images, calib, prev, password):
        luts = get_bev_to_parking_cameras_luts(images, calib, prev)
        if prev is None:
            return {}
        if password == "topsecret":
            luts = luts + 1
        return self.run_heads(images, images, prev, luts, calib)

def first_power(value):
    size = nn.next_power(value)
    while size:
        return size

class FromConfig(nn.Module):
    def __init__(self, config):
        super().__init__()
        self.heads = nn.ModuleDict()
        for item in config.heads:
            self.heads[item.name] = build_head(item)

    def forward(self, bev):
        results = []
        for head in self.heads.values():
            results.append(head(bev))
        return results

class OneByOne(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.extra = nn.ModuleDict()
        self.extra["motion"] = MotionHead(dim)
        self.extra["ray"] = RayHead(dim)
        self.blocks = nn.ModuleList([PlainHead(dim) for _ in range(4)])

    def forward(self, bev, other):
        for block in self.blocks:
            bev = block(bev)
        out = []
        for key in self.extra:
            out.append(self.extra[key](bev, other))
        return out
`,
};
const root = await mkdtemp(join(tmpdir(), 'denest-held-'));
for (const [path, text] of Object.entries(sources)) { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), text); }
const { facts } = await extractFacts(root), graph = buildGraph(facts);
test.after(() => rm(root, { recursive: true, force: true }));
const draw = intent => { const map = flowMap(graph, chooseEntry(graph, intent).id, { intent }).graph; assert.ok(validateGraph({ id: 'v1', ...map }).ok); return map; };
const steps = level => level.nodes.filter(n => !n.portal && !['input', 'result', 'error', 'store'].includes(n.kind));
const into = (level, node) => [...new Set(level.edges.filter(e => e.to === node.id && e.kind !== 'loop').flatMap(e => e.names))].sort();

test('each path of a loop over heads is its own block, with its condition, its data and the head it runs', () => {
  const logic = draw('Former.run_heads').layers.logic, blocks = steps(logic);
  assert.deepEqual(blocks.map(n => [n.label, n.when, into(logic, n)]), [
    ['PSDDecoderHead (psd)', 'if head is PSDDecoderHead', ['bev', 'cams', 'luts']],
    ['PSDHead (psd)', 'otherwise', ['bev']],
    ['MotionHead (motion)', 'else if name = motion', ['bev', 'prev']],
    ['RayHead (ray)', 'else if head is RayHead', ['angles', 'bev']],
    ['PlainHead (plain)', 'otherwise', ['bev']],
  ]);
  assert.equal(blocks[3].ref, 'model/heads.py:19', 'each block leads to its own code');
  assert.ok(logic.groups.some(g => g.kind === 'loop' && g.members.length === 5));
});

test('a block that stands for several heads opens into one block per head, and says what decides', () => {
  const map = draw('FromConfig.forward'), [block] = steps(map.layers.logic);
  assert.equal(block.label, 'heads: any of 3');
  assert.match(block.desc, /psd \(PSDHead\), motion \(MotionHead\), plain or plain_again \(PlainHead\)\. Which one is decided by cfg\.type/);
  const inside = map.subgraphs[block.child].layers.logic;
  assert.deepEqual(steps(inside).map(n => [n.label, n.when]), [['PSDHead', 'psd'], ['MotionHead', 'motion'], ['PlainHead', 'plain or plain_again']]);
  for (const n of steps(inside)) assert.deepEqual(into(inside, n), ['bev']);
  assert.ok(inside.nodes.some(n => n.portal === 'out'), 'what they give goes on outside');
});

test('heads put in one by one are found; a list of the same layer stays one plain block', () => {
  const map = draw('OneByOne.forward'), blocks = steps(map.layers.logic);
  assert.deepEqual(blocks.map(n => n.label), ['PlainHead.forward', 'extra: each of 2']);
  assert.deepEqual(steps(map.subgraphs[blocks[1].child].layers.logic).map(n => n.label), ['MotionHead', 'RayHead']);
});

test('a function that ends inside a loop still gives a valid map', () => { draw('first_power'); });

test('a way out early is said on the result', () => {
  assert.match(draw('Former.forward').layers.logic.nodes.find(n => n.kind === 'result').desc, /also ends early: if no prev/);
});

test('compared texts are sent only when they are keys of a loop; other texts never', () => {
  const sent = JSON.stringify([...facts.values()]);
  for (const text of ['hunter', 'topsecret']) assert.ok(!sent.includes(text), text);
  for (const key of ['psd', 'motion']) assert.ok(sent.includes(key));
});

test('a request starts at the function it names, whatever else it describes', () => {
  const start = intent => chooseEntry(graph, intent).qname;
  assert.equal(start('Former.forward: images -> backbone -> get_bev_to_parking_cameras_luts -> bev -> heads'), 'Former.forward');
  assert.equal(start('the heads (model/former.py:24)'), 'Former.run_heads');
  assert.equal(start('FromConfig.forward, then build_head'), 'FromConfig.forward');
});
