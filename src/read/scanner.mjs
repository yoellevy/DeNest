import { readdir,readFile,lstat,realpath } from 'node:fs/promises';
import { resolve,relative,sep,basename } from 'node:path';
import { safeRelativePath } from './schema.mjs';

const excludedDirectories=new Set(['.git','.denest','graphify-out','.pipeline','.tools','node_modules','dist','releases','.aws','.ssh','.codex','.agents','.venv','venv','__pycache__','test-results','playwright-report']);
const excludedFile=name=>/^\.env(?:\.|$)/i.test(name)||/^(?:credentials|secrets?|service[-_]account)(?:\.|[-_])/i.test(name)||['.npmrc','.pypirc','.netrc','.git-credentials'].includes(name)||/\.(?:pem|key|p12|pfx|sqlite(?:-wal|-shm)?|lock|log)$/i.test(name)||name==='package-lock.json'||name==='session.json'||name==='store.json'||name==='config.local.json';
export async function boundedRead(root,path,{maxBytes=1000000}={}) {
  if(!safeRelativePath(path))throw Error('Unsafe local path');
  const canonicalRoot=await realpath(root),requested=resolve(canonicalRoot,...path.split('/'));
  const rel=relative(canonicalRoot,requested);
  if(rel.startsWith('..'+sep)||rel==='..'||resolve(requested)===canonicalRoot)throw Error('Path escapes local root');
  let cursor=canonicalRoot;
  for(const part of rel.split(sep)){cursor=resolve(cursor,part);if((await lstat(cursor)).isSymbolicLink())throw Error('Symbolic links are excluded');}
  const actual=await realpath(requested),resolvedRel=relative(canonicalRoot,actual);
  if(resolvedRel.startsWith('..'+sep)||resolvedRel==='..')throw Error('Resolved path escapes local root');
  const info=await lstat(actual);if(!info.isFile()||info.size>maxBytes)throw Error('File is unavailable or exceeds local limit');
  if(path.split('/').some(part=>excludedDirectories.has(part))||excludedFile(basename(path)))throw Error('Local policy excludes this path');
  const buffer=await readFile(actual);if(buffer.length>maxBytes||buffer.includes(0))throw Error('Binary or oversized artifact excluded');
  return buffer.toString('utf8');
}

// Repository-relative paths of the files a scan may read, in a stable order. Excluded folders and secret files are skipped.
export async function listFiles(root,{maxFiles=2000,exclude=[],onDirectory=()=>{}}={}) {
  root=await realpath(root);
  const files=[],excluded=path=>exclude.some(prefix=>path===prefix||path.startsWith(prefix+'/'));
  const walk=async(dir)=>{
    for(const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
      const absolute=resolve(dir,entry.name),path=relative(root,absolute).split(sep).join('/');
      if(entry.isSymbolicLink()||excluded(path))continue;
      if(entry.isDirectory()) {
        if(excludedDirectories.has(entry.name))continue;
        onDirectory(path);
        await walk(absolute);
      } else if(entry.isFile()&&!excludedFile(entry.name)) {
        if(files.length>=maxFiles)throw Error('Workspace exceeds maxFiles; narrow the root or raise the explicit local limit');
        files.push(path);
      }
    }
  };
  await walk(root);
  return files;
}
