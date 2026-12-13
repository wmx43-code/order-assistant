// Build, sign, then verify the exact ZIPs installed by the macOS updater.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { extractFile, getRawHeader } from '@electron/asar';
import plist from 'plist';
import yaml from 'js-yaml';
import { parseManifestSha512, pickInAppAsset, prepareMacUpdate } from '../../app/main/updater.mjs';

// Surface the failing bundle check on the Actions summary, even without log access.
process.on('uncaughtException', error => {
  console.error(error);
  const detail = String(error.message).slice(0, 950).replaceAll('%','%25').replaceAll('\n','%0A').replaceAll('\r','%0D');
  console.log('::error::' + detail);
  process.exitCode = 1;
});

const pkg = JSON.parse(readFileSync('package.json','utf8'));
const config = yaml.load(readFileSync('electron-builder.yml','utf8'));
assert.equal(process.platform,'darwin','Mac releases require native codesign and ditto');
assert(config.mac.identity && config.mac.forceCodeSigning, 'Refusing to build an unsigned Mac update');
const personal = process.argv.includes('--personal');
if (personal) {
  assert(['arm64','x64'].includes(process.arch), '只支持 Apple 芯片或 Intel Mac');
  assert.equal(config.mac.identity, '-', '个人构建仅使用本机临时签名');
}
const output = resolve('dist');
const files = [];
function run(cmd, args, cwd = process.cwd()) {
  try {
    console.log(execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
  } catch (error) {
    const log = [error.stdout, error.stderr].filter(Boolean).join('\n');
    console.error(log);
    const reason = log.split('\n').find(line => /⨯|error|failed/i.test(line));
    throw new Error(cmd + ' failed: ' + (reason || error.message) + '\n' + log.slice(-550));
  }
}
mkdirSync(output, { recursive: true });

// Seal the exact build inputs in Resources so the settings button never
// downloads or executes an unverified installer script.
const inputs = ['app','lib','resources/icon.png','package.json','package-lock.json',
  'electron-builder.yml','electron.vite.config.mjs','.github/scripts/mac-zip.mjs','scripts/build-mac-local.sh'];
for (const item of inputs) {
  cpSync(item, join(output,'personal-source',item), {
    recursive: true,
    filter: source => !/(^|\/)(node_modules|\.env(?:\..*)?|\.git|\.DS_Store|dist|out)(\/|$)/.test(source),
  });
}

function verifyBundle(app,arch) {
  const contents=join(app,'Contents');
  const res=join(contents,'Resources');
  const info=plist.parse(readFileSync(join(contents,'Info.plist'),'utf8'));
  assert.equal(info.CFBundleIdentifier,config.appId);
  assert.equal(info.CFBundleShortVersionString,pkg.version);
  assert.equal(info.CFBundleExecutable,config.productName);
  const binary=join(contents,'MacOS',info.CFBundleExecutable);
  accessSync(binary,constants.X_OK);
  const framework=join(contents,'Frameworks','Electron Framework.framework');
  assert(lstatSync(join(framework,'Versions','Current')).isSymbolicLink());
  const native=join(res,'app.asar.unpacked','node_modules','@img');
  const addon=join(native,'sharp-darwin-'+arch,'lib','sharp-darwin-'+arch+'.node');
  const libs=join(native,'sharp-libvips-darwin-'+arch,'lib');
  const lib=readdirSync(libs).find(name=>name.endsWith('.dylib'));
  assert(lib,'Missing Darwin libvips');
  // Explicitly validate Mach-O libraries under Resources in addition to the app seal.
  for (const file of [addon, join(libs,lib)]) {
    run('/usr/bin/codesign',['--verify','--strict','--verbose=2',file]);
  }
  for (const file of [binary,join(framework,'Electron Framework'),addon,join(libs,lib)]) {
    const description=execFileSync('file',['-Lb',file],{encoding:'utf8'});
    assert.match(description,/Mach-O/);
    assert(description.includes(arch==='arm64' ? 'arm64' : 'x86_64'),description);
  }
  const archive=join(res,'app.asar');
  for (const item of inputs.filter(file => file.includes('.'))) {
    assert(readFileSync(join(res,'personal-source',item)).equals(readFileSync(item)), 'Missing personal build input ' + item);
  }
  assert(readFileSync(join(res,'personal-source','app/main/index.mjs')).equals(readFileSync('app/main/index.mjs')));
  const digest=createHash('sha256').update(getRawHeader(archive).headerString).digest('hex');
  assert.equal(info.ElectronAsarIntegrity['Resources/app.asar'].hash,digest);
  const appPkg=JSON.parse(extractFile(archive,'package.json'));
  assert.equal(appPkg.version,pkg.version);
  assert(extractFile(archive,appPkg.main.replace(/^\.\//,'')).length>0);
  for (const skill of readdirSync('app/skills')) {
    if (!statSync(join('app/skills',skill)).isDirectory()) continue;
    assert(readFileSync(join(res,'skills',skill,'SKILL.md')).equals(readFileSync(join('app/skills',skill,'SKILL.md'))));
  }
  // Exercise the packaged runtime and its bundled native dependencies, without
  // opening a workbench, connecting to a shop, or running any automations.
  if (arch===process.arch) {
    const sharp=join(res,'app.asar.unpacked','node_modules','sharp');
    run('/usr/bin/env',['ELECTRON_RUN_AS_NODE=1',binary,'-e',
      'console.log(require(process.argv[1]).versions.vips)',sharp]);
  }
}

for (const arch of personal ? [process.arch] : ['arm64','x64']) {
  // Install the target's native sharp and libvips separately for each architecture.
  const stage='mac-source-'+arch;
  const build='mac-output-'+arch;
  mkdirSync(stage);
  for (const file of ['package.json','package-lock.json','out']) cpSync(file,join(stage,file),{recursive:true});
  run('npm',['ci','--omit=dev','--ignore-scripts','--os=darwin','--cpu='+arch,
    ...(personal ? ['--no-audit','--no-fund'] : [])],stage);
  run('node_modules/.bin/electron-builder',['--config','electron-builder.yml','--mac','dir','--'+arch,
    '--publish','never','--config.npmRebuild=false','--config.electronVersion='+pkg.devDependencies.electron,
    '--config.directories.app='+stage,'--config.directories.output='+build]);
  const parent=join(build,arch==='arm64' ? 'mac-arm64' : 'mac');
  const name=config.productName+'.app';
  const url='Order-Workbench-'+pkg.version+'-'+arch+'.zip';
  const zip=join(output,url);
  // Keep framework symlinks, executable permissions and the signed resource seal.
  run('/usr/bin/ditto',['-c','-k','--keepParent',name,zip],parent);
  const extracted=await prepareMacUpdate(zip,resolve(build),arch,pkg.version);
  verifyBundle(extracted,arch);
  if (!personal) files.push({url,sha512:createHash('sha512').update(readFileSync(zip)).digest('base64'),size:statSync(zip).size});
  console.log('Verified',url);
}
if (!personal) {
  const manifest=yaml.dump({version:pkg.version,files,path:files[0].url,sha512:files[0].sha512,releaseDate:new Date().toISOString()},{lineWidth:-1});
  const assets=files.map(({url})=>({name:url,browser_download_url:'https://github.com/'+url}));
  for (const [i,arch] of ['arm64','x64'].entries()) {
    const asset=pickInAppAsset(assets,'darwin',arch);
    assert.equal(asset.name,files[i].url);
    assert.equal(parseManifestSha512(manifest,asset.name),files[i].sha512);
  }
  writeFileSync(join(output,'latest-mac.yml'),manifest);
}
