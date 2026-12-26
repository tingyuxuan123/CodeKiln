/** Local patcher for the supplied 1.2.30 distribution. Never execute the input at build time. */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Script } from 'node:vm';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { build, transformWithEsbuild } from 'vite';

const root = import.meta.dirname;
const original = process.argv[2];
if (!original) throw new Error('请传入原版 Moonvy 1.2.30 CCX 路径');
const bytes = readFileSync(original);
if (
  createHash('sha256').update(bytes).digest('hex') !==
  'af2bcf0973d7957fee19f6d282342b3f7c157c9ef2ef03a0b7e3bc7394916bd1'
) {
  throw new Error('不是已核对的 Moonvy 1.2.30 原包，请勿对不同版本套用补丁');
}
const files = unzipSync(bytes);
const source = strFromU8(files['assets/index-B88zX_dK.js']);

// Retain specific local modules rather than booting the vendor's cloud app with a rewritten URL.
function between(start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error(`无法定位 ${start} … ${end}`);
  return source.slice(a, b);
}
function patch(text, before, after) {
  if (text.split(before).length !== 2) throw new Error(`补丁定位不唯一：${before}`);
  return text.replace(before, () => after);
}

const vue = [
  between('(function () {', 'const uxp$1='),
  between('typeof window<"u"&&typeof window.SVGElement', 'window.File=Blob;'),
  between('/**\n* @vue/shared', 'const uxp=require("uxp")'),
  `const ${between('isLightScheme=ref(!1);function checkIsLight', 'function installThemeObserver')}`,
].join('\n');

const ps = [
  'const uxp=require("uxp"), photoshop$1=require("photoshop");',
  between('const addSelectedEvent=', 'async function findLayersByName'),
  between('function rollString$1(', 'async function openShellTempFile'),
  between('async function ensureTempSubDir(', 'async function clearDir('),
  between('function decimalAdjust(', 'function clone$1('),
  between('function arrayToMap(', 'async function when('),
  between('function rollString(', 'function versionCompare('),
  between('function stripImageMetadata(', 'var commonjsGlobal='),
  `const ${between('getSelectionLayers=()=>', ',photoshop=Object.freeze')};`,
  'const api={getLayerIndexById,getLayerById,getLayerRawInfo,getDocByName,getSelectionArtboards,getActiveDocumentId,selectAllArtboards,os:{ensureTempSubDir}};',
  between('async function sortArtboardsForUpload(', 'async function sortUploadedArtboards('),
].join('\n');

let engine = [
  'function diagnosticCheckpoint(){}',
  'const app={ram:{designRatio:2,designPlatform:"Web",enableLimitSliceSize:true}};',
  between('class Genome{', 'const storageKey="moonvy-diagnostics-v1"'),
  between('class SliceVisibilityManager{', 'function bind(g,D){return function(){return g.apply'),
].join('\n');
// The receiver consumes only the native base PNG, never the cloud-only 4x copy or 256px cover.
engine = patch(engine, 'I=await sha256(D)', 'I="local-"+(this.sequence=(this.sequence||0)+1)');
// Don't reuse the cloud viewer's 2x preview normalization for native-size handoff files.
engine = patch(engine, 'G=256,H=2/F;', 'G=256,H=1;');
engine = patch(
  engine,
  'q=limitMaxSize($,j,H);',
  'q=limitMaxSize($,j,H);if(q.isLimited)throw new Error("画板原图尺寸过大，请缩小画板后再发送");'
);
// Both the filter and the page-wide adjustment fallback must respect explicit bounds,
// including -slice- helpers made by the vendor as solid-fill shape layers.
const unmarked = '!hasSliceName$1(g.name)&&!hasFixedSliceName$2(g.name)&&';
engine = patch(engine, '&&[LayerKind.INVERSION,', `&&${unmarked}[LayerKind.INVERSION,`);
engine = patch(engine, ',[LayerKind.SELECTIVECOLOR,', `,${unmarked}[LayerKind.SELECTIVECOLOR,`);
engine = patch(
  engine,
  'let ee,te,Q=hasFixedSliceName$2(F);',
  'J=true;let ee,te,Q=hasFixedSliceName$2(F);'
);
engine = patch(
  engine,
  between('let X;try{X=P?await exportDocByExportManager', 'return{preview:{type:X.type'),
  'const X=Z;'
);
engine = patch(engine, 'te.preview=Q.preview,te.image=Q.image', 'te.image=Q.image');
// Never turn a failed designer slice into a seemingly successful transfer.
engine = patch(engine, 'return V&&((ee=P.children)', 'V&&((ee=P.children)');
engine = patch(
  engine,
  'P=handlerFixedSliceLayers(P),V&&',
  'P=handlerFixedSliceLayers(P);if((V||hasSliceName$1(g.name))&&!P.__slices?.baseSlice)throw new Error("请检查切图「"+g.name+"」的像素或边界");return V&&'
);
engine = patch(
  engine,
  between(
    'if(!(Q instanceof InvalidFixedSliceBoundsError))throw Q;',
    '}P=Object.assign(P,{id:g.id'
  ),
  'throw Q;'
);
engine = patch(engine, 'console.warn("[UP] 记录 -slice- 初始可见性失败:",D)', 'throw D');

// Use the vendor PageUp selection and PageSlice component (including fixed-size creation).
const slicePage = `${between('async function setLayerSlice()', ',_sfc_main$6={},_hoisted_1$6=')};`;
let uploadPage = between(
  'const _hoisted_1$9={class:"PageUp Page"',
  ',createVNode(UploadOverwriteSelect)]'
);
uploadPage = patch(uploadPage, 'let D=ref([]);', 'let D=shallowRef([]),selectedDoc;');
uploadPage = patch(
  uploadPage,
  'let H=stopwatch(),V=api.getSelectionArtboards();console.log("[refreshSelectedArtboards]",H()),D.value=V',
  'selectedDoc=api.getActiveDocumentId();D.value=api.getSelectionArtboards()'
);
uploadPage = patch(
  uploadPage,
  'onlyDoc:(V==null?void 0:V[0])===H',
  'onlyDoc:photoshop$1.app.activeDocument.artboards.length===0'
);
uploadPage = patch(
  uploadPage,
  'toDisplayString(X.name)',
  'toDisplayString(X.name)+(X.visible===false?"（隐藏）":"")'
);
uploadPage = patch(
  uploadPage,
  'let V=api.getSelectionArtboards().map(W=>W.id);',
  'if(selectedDoc!==H){P();return}let V=D.value.map(W=>W.id);'
);
uploadPage +=
  '],32),createVNode(DirectControls,{onSend:G,selected:unref(D).length},null,8,["selected"])])}}});';

const result = await build({
  root,
  configFile: false,
  logLevel: 'error',
  build: {
    write: false,
    target: 'es2020',
    minify: false,
    lib: { entry: path.join(root, 'panel.ts'), name: 'Direct', formats: ['iife'] },
  },
});
const adapter = (Array.isArray(result) ? result[0] : result).output[0].code;
const patched = [
  vue,
  ps
    .replace('exportDocByExportManager]:",fs,', 'exportDocByExportManager]:",')
    .replace('fs.readFileSync(V,{})', 'await readTemp($,H)')
    .replace('fs.readFileSync(G,{})', 'await readTemp(P,U)'),
  'async function readTemp(dir,name){return new Uint8Array(await (await dir.getEntry(name)).read({format:uxp.storage.formats.binary}))}',
  engine,
  slicePage,
  adapter,
  'const {DirectControls,startUpSpec,debounce,mount}=Direct.connect({api,ps:photoshop$1,app,genPackage,genGenome,SliceVisibilityManager,sortArtboardsForUpload,createVNode,createApp,ref,updateTheme});',
  uploadPage,
  'mount(_sfc_main$9,_sfc_main$7);})();',
].join('\n');
// The stock debug calls log entire PS objects (including layer text) on every visit.
const { code: program } = await transformWithEsbuild(patched, 'main.js', {
  target: 'es2020',
  pure: ['console.log', 'console.group', 'console.groupEnd'],
  minifySyntax: true,
  legalComments: 'inline',
});
if (/moonvy\.com|\/anynode\/|XMLHttpRequest|\bfs\b|\.openExternal\(|\beval\(/.test(program))
  throw new Error('包含非预期的宿主或云端代码');
new Script(program);
const manifest = JSON.parse(strFromU8(files['manifest.json']));
manifest.id = 'com.codekiln.moonvy.direct';
manifest.name = 'CodeKiln 直传 · 月维二开版';
manifest.version = '1.2.31';
manifest.entrypoints[0].id = `${manifest.id}.panel`;
manifest.entrypoints[0].label.default = manifest.name;
manifest.requiredPermissions = { localFileSystem: 'request', network: { domains: 'all' } };
const dist = path.join(root, 'dist');
const output = {
  'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
  'index.html': strToU8(
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="panel.css"></head><body><div id="app"></div><script src="main.js"></script></body></html>'
  ),
  'main.js': strToU8(program),
  'panel.css': strToU8(
    strFromU8(files['assets/index-M2KGSij-.css']) +
      '\n' +
      readFileSync(path.join(root, 'panel.css'), 'utf8')
  ),
};
for (const [name, data] of Object.entries(files))
  if (/^icons\/[\w@.-]+\.png$/.test(name)) output[name] = data;
for (const [name, data] of Object.entries(output)) {
  const target = path.join(dist, 'unpacked', name);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, data);
}
const out = path.join(dist, `moonvy-codekiln-${manifest.version}.ccx`);
writeFileSync(out, zipSync(output));
console.log(`已生成 ${out}`);
