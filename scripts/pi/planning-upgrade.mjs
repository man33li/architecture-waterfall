import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The roles release has a different holdInline ABI from the standing adapter.
// Only replace a reviewed monitor/widget pair and retain its native dependencies.
const roles = {
  'factory/monitor.mjs': 'c6a4a271522784f60136a52f98bed9bd01266d97448e025a14887e10b9cc5c60',
  'factory/widget.mjs': '0d7dc2cd3bb55520a4130a6a81305864a3cfe6095895765a1d8af63d470826d8',
  'factory/coordination.mjs': '00fcd56c8faad228c2b440f1309f5ace74a842706208c985dadbcc29b8f87b62',
  'factory/mutation-paths.mjs': 'd218685b090a821dc6ef866803dbb0783f8635c3c89af0480ed61466ee474bd3',
  'factory/service.mjs': '200e801a8ab3bc83e4c801aafffdfe5ae6c03382614d712050c6097c80f9c899',
  'native-host.mjs': 'e5486de5e1dadf0941faa2bf01d6deb629d9370cb6bfa713d3e004c3d2c43a36',
  'extension.mjs': '4980051c9cd59cca3d6e64f2c5531ceee6778b97a854bbb9854dd34b33b66298',
};

const efficiency = {
  ...roles,
  'factory/monitor.mjs': '43d766eb4b313579378cd2918bf4faae05bd8716d32f75d82fbf597f0bd4d4b3',
  'factory/widget.mjs': '57ca42f37cb50a420c2561e729fe35e52504adce55dfabe3d4fdd36486f33843',
  'factory/dialogue.mjs': 'b7d6999d6b3fb6748c74e2b0ad1f06e2c66f8e3e105d23ec42720452f4e7c2de',
  'child-policy.mjs': '96b07ddc4a29a1af2213edd53ac90c2d8d860cec57c36ade4d0c75b682793f22',
  'memory.mjs': '7b85963c4df89d04bc926795a54283064764d7c31356fa206dccbf0e9c1ad6f2',
};

const codeMode = {
  ...efficiency,
  'factory/monitor.mjs':'ad580a94ccb13f50f98504ab923f6410cb45b145f548706f5b57a667aca81409',
  'factory/capabilities.mjs':'c9bfd64e637b0960fa9e22cb2f86ca291a805eaa4fc08b27521ba3b16a47373d',
};

const routed = {
  ...codeMode,
  'native-host.mjs':'4663ca8bd4a01ab1a3de08723156d1a6e40626e6323806cca4f6d257680cb89e',
  'factory/monitor.mjs':'31144fde1edf85774493af3e4a737eb17b68b17d603cfa8fd177e951cbc046ef',
  'factory/routing.mjs':'2ef2270550f5538b64e751abf3c510685fad56a295e26250eeeb3ce48984cbf0',
};

const native = {
  ...routed,
  'native-host.mjs':'cba15fa96671e9f575f9b781abd88275f83a1dce76716bc2aac25267038011ff',
  'factory/monitor.mjs':'d3aa1376542e67608126e88aa1c3fb703086580fbd346294fb2635044ce50e9a',
  'factory/roles.mjs':'bcbc466c0424bfcbd32d0ebf3ae68e221bb8b0f83b1583b346b372fcdbde5bc9',
  'factory/routing.mjs':'7aea7ee0d70629674681407041c2b1b1e5ee24a3fd3e460203badfce107d31d4',
};

const swarm = {
  ...native,
  'factory/monitor.mjs':'cf7c9e844f366d1f68472f64b1932aef758c66601336ae116e7f81a0d86f16f8',
  'factory/fanout.mjs':'9024ed2390affd469069d3db6a859bd2dd004bbcf7df96ce8ede21daace467c6',
  'factory/swarm.mjs':'eb2adaa0eb037041822098927bbf6a8c4c6c441bd2e16eb8421816295903b351',
};

const approval = {
  ...swarm,
  'extension.mjs':'60d0ba4db4338c4c70f62dcb21e9ea10a1df4381352460ed3523836209e21a0c',
  'native-host.mjs':'7ecf947440243e37ac08d2ed6b67d16384d441785f83d67412041f92498983a1',
  'factory/monitor.mjs':'ab7995ca1c5ef77d2f3b4cbbd5815d89bf65cc10d5d58df221bcf82d0f0d092b',
  'factory/dialogue.mjs':'1f40220cc4f773811b01dcda5f9e194b20cb2c904689abb9fb093b2138e6c876',
  'factory/grants.mjs':'6ec1fc1af68cb86685489f5dee6bbf06f0deb1973d95e163d2e3535902d6f3be',
  'builder/project-policy.mjs':'c5fc71714781a9635e837b2a393a5199517455fb76d0c1aaec01eaad8eb66595',
};

const engineering = {
  ...approval,
  'native-host.mjs':'b549261287c819b8ebf967872c19278765b0bc76b5938ae1c51721bda2f71fbb',
  'builder/project-policy.mjs':'5254a932ec1ec1a6d0e9fdc532d60ef0eb68eb8890854536739d51db226a70a8',
  'builder/lane.mjs':'85a48c389119f061832d8cd034c1d65b34ce402b891d8f8c4261c7af1f70706a',
  'builder/child.mjs':'a18b0bb898439652302d5a7f9e4d4d26e1d1d572ae71c8dd75b5f595a687282a',
  'factory/monitor.mjs':'0b896c610927cb395d211077137b2fce46e1e77f3840c0335f8037a6d590e7af',
  'factory/fanout.mjs':'0d09f893fba477c65840a5ba271b1b3c3adbde28e2041171d95bb9ea9fc056d8',
  'child-policy.mjs':'37989e7f3fc9360e3e8dedd54eee128faeedfc6c35289f167d04c514695db60c',
  'tester/child.mjs':'16f97a1d53493f2caf9b62acc540342229e812812fa56be29f53852f67d549ab',
};

const trust = {
  ...engineering,
  'extension.mjs':'c77ca7003220816d76d18a82aeac2311d26658b478aa55d0504d18be8784a809',
  'native-host.mjs':'b1f3b4af9cd887aa7a6809fde42a33668215557f43d1164c11fb7db010859115',
  'child-policy.mjs':'449a1bccd1d4ddc4f352687947a1d3e512552ec95ad783b38bbc904b9adb7bf8',
  'tester/child.mjs':'b08f065ae1319e4a180f266be7062229a29ea4304c311b9a5ae151b9c3ab19be',
  'builder/project-policy.mjs':'f80091423666c637459ddc7f0b469192894da783aba4f5a25575b5fc32c28f45',
  'builder/child.mjs':'d84bbbce558a3a1089c030bbc4dd8479fa4535d7252dd86d2d20fbd7cb966008',
  'builder/lane.mjs':'da0dc31c49c8d2934ce4db4959a6b3f67f3a6fffd735a33ffb5d8b81b001256b',
  'factory/monitor.mjs':'ee80ee49199d821f342dab45b66385a68b509b44dc812340c71a5576a046f605',
  'factory/grants.mjs':'79ba625aac99a0bc0e27d99253c85f9933d372a680805f57410a567ef94d1dea',
};

const projects = {
  ...trust,
  'extension.mjs':'cf9e1062dcfc7f5ffe54091c3e2b1cf8c048438ec873389c43bc38d7aa4ce83d',
  'workflow.mjs':trust['extension.mjs'],
  'factory/monitor.mjs':'91ecd88eaff39c470ad29db3bb794e44798a980b390c0f449ed612260c9243e9',
};

const discovery = {
  ...projects,
  'factory/grants.mjs':'9d38704b1a8ec53cc2bcac77670f35c5ad9fa55003e1da11dfdaff0b85bcfeca',
};

const review = {
  ...discovery,
  'extension.mjs':'e81ba099ae54a00909f7bbb8eae32d1902f68a91b1980df959f069a2ff38a644',
  'factory/monitor.mjs':'ee6b300988a303dc31e59286111e3abe2b9bc560b2c8e522ee7baa81c1284f91',
};

const widget = {
  ...review,
  'extension.mjs':'a7f8136d07fa8e7629fe0a63ec56f5699accd1f112d063e0b364c81a7dfc2a36',
  'factory/monitor.mjs':'a2ac7b0403e46de564b2d8d4ffe5eeb53180fbd698474046f993f121d81b051b',
};

const status = {
  ...widget,
  'factory/monitor.mjs':'fbcb55aa4416866ee8c772532abd0acfc2f3ea5880b6f2cb76328d65cb66e1e7',
};

// SHA-256 of the sorted sha256sum manifest of each published workbench.
const workbenches=new Map([
  [engineering,'0cf4d50e4c5f790cbf207e90aa18b7e7e50973ee2f94034a6a86fe309d8c0039'],
  [trust,'caa3c46e7f62dd264cc3697e01269dba6a43df3993d1e3d22a65a15b46884ab7'],
  [projects,'56cdc0403743c85bcb6152c652525214f557843ffe2f1ce3119039078289a60d'],
  [discovery,'3aacc62a9f21f9fa849d5e4eee4e1475dbd79d227e4ffe974f944b4b715c416f'],
  [review,'53568b32295bd910a5f953e78332d539e2cadcfe7ea9876308b0984c4cec8bd7'],
  [widget,'8b2b0bf37ac9d45b4b47a8171ea046c68798d4f6631fcfd05c755b0ae5bd2d98'],
  [status,'7c1c5c66aacf8124594a69b56fd1b2b3d6ee7a8c7cc827433d967cfa15d11641'],
]);

function checkWorkbench(root,expected) {
  const dir=path.join(root,'factory/workbench');
  const manifest=createHash('sha256');
  const mismatch='Reconcile local workbench changes before upgrading';
  if (!fs.lstatSync(dir,{throwIfNoEntry:false})?.isDirectory()) throw Error(mismatch);
  for (const file of fs.readdirSync(dir).sort()) {
    const name=path.join(dir,file);
    if (!/^[a-z]+\.mjs$/.test(file) || !fs.lstatSync(name).isFile()) throw Error(mismatch);
    manifest.update(createHash('sha256').update(fs.readFileSync(name)).digest('hex')+'  '+file+'\n');
  }
  if (manifest.digest('hex')!==expected) throw Error(mismatch);
}

function projectRelease(root) {
  const hash=file=>createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex');
  const entry=hash('extension.mjs');
  if (entry===widget['extension.mjs'])
    return hash('factory/monitor.mjs')===status['factory/monitor.mjs'] ? status : widget;
  if (entry===review['extension.mjs']) return review;
  return hash('factory/grants.mjs')===discovery['factory/grants.mjs'] ? discovery : projects;
}

export function checkRoles(root, codemode) {
  const prior = fs.existsSync(path.join(root, 'factory/capabilities.mjs'));
  const routing = fs.existsSync(path.join(root,'factory/routing.mjs'));
  const nativeRoles = fs.existsSync(path.join(root,'factory/roles.mjs'));
  const nativeBase = fs.existsSync(path.join(root,'workflow.mjs')) ? projectRelease(root) :
    fs.existsSync(path.join(root,'factory/workbench/trust.mjs')) ? trust :
    fs.existsSync(path.join(root,'factory/workbench')) ? engineering :
    fs.existsSync(path.join(root,'factory/grants.mjs')) ? approval :
    fs.existsSync(path.join(root,'factory/swarm.mjs')) ? swarm : native;
  const expectedFiles = !codemode ? roles : nativeRoles ? nativeBase : routing ? routed : prior ? codeMode : efficiency;
  if (workbenches.has(expectedFiles)) checkWorkbench(root,workbenches.get(expectedFiles));
  else if (fs.existsSync(path.join(root,'factory/workbench')))
    throw Error('Reconcile local workbench changes before upgrading');
  for (const [file, expected] of Object.entries(expectedFiles)) {
    const bytes = fs.readFileSync(path.join(root, file));
    if (createHash('sha256').update(bytes).digest('hex') !== expected)
      throw Error(`Unsupported ${codemode ? 'efficiency' : 'roles'} release: review ${file} before upgrading`);
  }
  for (const name of ['workflow-critic', 'workflow-complex-builder'])
    fs.accessSync(path.join(root, 'profiles', `${name}.md`), fs.constants.R_OK);
  if (!codemode && fs.existsSync(path.join(root, 'factory/dialogue.mjs'))) throw Error('Release already has a dialogue adapter');

  // The bridge is generated per managed installation. Never rebind it to another SDK.
  const install = process.env.PI_MANAGED_INSTALL_ROOT || path.join(os.userInfo().homedir, '.pi/agent/install');
  const version = fs.readFileSync(path.join(install, 'current-version'), 'utf8').trim();
  if (version !== '1.11.0') throw Error(`Verify the Pi path API before staging for ${version}`);
  const api = fs.realpathSync(path.join(install, 'releases', version, 'node_modules',
    '@earendil-works/pi-coding-agent/dist/core/tools/path-utils.js'));
  const bridge = fs.readFileSync(path.join(root, 'factory/pi-path-api.mjs'), 'utf8');
  if (bridge !== `export { readCandidates, resolveToCwd } from ${JSON.stringify(api)};\n`)
    throw Error('Unexpected Pi path API bridge in roles release');
  if ([projects,discovery,review,widget,status].includes(expectedFiles)) return 'projects';
  return expectedFiles===trust ? 'trust' : expectedFiles===engineering ? 'engineering' : expectedFiles===approval ? 'approval' : nativeRoles ? 'native' : routing ? 'routed' : 'legacy';
}
