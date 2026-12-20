// The code files of another branch or commit, written to a temporary folder. The project's own files, its current
// branch and its staged changes are never touched, and git is kept from using the network.
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fail = message => { throw Object.assign(Error(message), { status: 422 }); };
const wanted = /(?:\.(?:[cm]?[jt]s|[jt]sx|py|gd)|(?:^|\/)(?:package|[jt]sconfig[\w.-]*)\.json)$/i;
export function git(root, args, { input, env = {} } = {}) {
  const result = spawnSync('git', args, { cwd: root, input, encoding: 'utf8', maxBuffer: 256_000_000, windowsHide: true,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_LFS_SKIP_SMUDGE: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...env } });
  if (result.error) fail('git is needed to compare branches, and it could not be started');
  return { ok: result.status === 0, out: result.stdout, error: result.stderr.trim() };
}

export function currentBranch(root) {
  const name = git(root, ['branch', '--show-current']).out.trim() || git(root, ['rev-parse', '--short', 'HEAD']).out.trim();
  return { name, unsaved: !!git(root, ['status', '--porcelain', '--untracked-files=no']).out.trim() };
}
export function resolveRef(root, name) {
  if (!git(root, ['rev-parse', '--is-inside-work-tree']).ok) fail('This project is not in a git repository, so there are no branches to compare');
  for (const ref of [name, 'origin/' + name]) {
    if (!/^[\w./@~^{}+-]+$/.test(ref) || ref.startsWith('-')) break;
    const found = git(root, ['rev-parse', '--verify', '--quiet', ref + '^{commit}']);
    if (found.ok) return { name: ref, commit: found.out.trim() };
  }
  const branches = git(root, ['for-each-ref', '--sort=-committerdate', '--count=8', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']).out.trim().split('\n').filter(Boolean);
  fail(`There is no branch or commit "${name}".${branches.length ? ` Branches: ${branches.join(', ')}` : ''}`);
}

// Runs work with the folder that holds the project as it is in that commit, then removes it.
export async function withCommit(root, commit, work) {
  const folder = await mkdtemp(join(tmpdir(), 'denest-branch-'));
  try {
    const env = { GIT_INDEX_FILE: join(folder, 'index') }, files = join(folder, 'files'), inside = git(root, ['rev-parse', '--show-prefix']).out.trim();
    await mkdir(join(files, ...inside.split('/').filter(Boolean)), { recursive: true });
    // Plain files only: no links, no submodules. Paths are from this folder.
    const list = git(root, ['ls-tree', '-r', '-z', commit]).out.split('\0').map(line => /^(100\d+) blob \w+\t(.+)$/s.exec(line)?.[2]).filter(path => path && wanted.test(path));
    if (list.length) {
      const read = git(root, ['read-tree', commit], { env }), written = read.ok && git(root, ['checkout-index', '--force', '-z', '--stdin', `--prefix=${files.replaceAll('\\', '/')}/`], { env, input: list.join('\0') + '\0' });
      if (!written?.ok) fail(`The files of that branch could not be read: ${(written || read).error.split('\n')[0]}`);
    }
    return await work(join(files, ...inside.split('/').filter(Boolean)));
  } finally { await rm(folder, { recursive: true, force: true, maxRetries: 3 }); }
}
