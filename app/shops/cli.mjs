#!/usr/bin/env node
// ADS 店铺数据缓存（独立运行，不启动 Electron）：
//   node app/shops/cli.mjs detect [--json]
//   node app/shops/cli.mjs import [--env <envId>] [--json]
//   node app/shops/cli.mjs show [--json]
//   node app/shops/cli.mjs path [--json]
// 公共参数：--dir <缓存目录>（默认 %LOCALAPPDATA%\order-workbench\shops）
import { detect, importOrRefresh, listCachedShops, cacheFilePath, defaultCacheDir } from './index.mjs';

const usage = `用法：node app/shops/cli.mjs <命令> [选项]

命令：
  detect                 检测 AdsPower 环境和可读取的 Etsy 店铺（只读）
  import [--env ID]      检测后读取订单并写入本地缓存；省略 --env 时刷新全部可读店铺
  refresh [--env ID]     同 import
  show                   查看本地缓存里有哪些店铺、各多少单、上次成功导入时间（不连浏览器）
  path                   打印缓存文件路径

选项：
  --env <envId>         只操作指定 ADS 环境
  --dir <目录>          指定缓存目录（默认 ${defaultCacheDir()}）
  --json                输出 JSON
  --help, -h            显示本帮助
`;

function parseArgs(argv) {
  const options = { command: 'help', envId: undefined, dir: undefined, json: false, help: false };
  let start = 0;
  if (argv[0] && !argv[0].startsWith('-')) {
    options.command = argv[0];
    start = 1;
  }
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--env') {
      options.envId = argv[++i];
      if (!options.envId) throw new Error('--env 需要一个环境 ID');
    } else if (arg.startsWith('--env=')) options.envId = arg.slice('--env='.length);
    else if (arg === '--dir') {
      options.dir = argv[++i];
      if (!options.dir) throw new Error('--dir 需要一个目录');
    } else if (arg.startsWith('--dir=')) options.dir = arg.slice('--dir='.length);
    else throw new Error(`未知参数：${arg}`);
  }
  return options;
}

function printShops(shops) {
  if (!shops.length) {
    console.log('没有可读取的店铺。');
    return;
  }
  for (const shop of shops) {
    if (shop.readable) {
      const name = shop.displayName || shop.shopName;
      const etsy = shop.shopName && shop.shopName !== name ? `，Etsy ${shop.shopName}` : '';
      console.log(`- 可读取：${name}（文件夹 ${shop.folder || name}，环境 ${shop.envId}，${shop.orderTabCount} 个订单页${etsy}${shop.duplicateEnvIds?.length ? `；另有环境 ${shop.duplicateEnvIds.join('、')}` : ''}）`);
    } else {
      console.log(`- 不可读取：环境 ${shop.envId}：${shop.error || '未知原因'}`);
    }
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help || options.command === 'help') {
    console.log(usage);
    return 0;
  }
  const cacheOptions = options.dir ? { dir: options.dir } : {};
  const command = options.command;
  if (command === 'path') {
    const file = cacheFilePath(cacheOptions);
    if (options.json) console.log(JSON.stringify({ cachePath: file, defaultDir: defaultCacheDir() }, null, 2));
    else console.log(file);
    return 0;
  }
  if (command === 'show') {
    const data = listCachedShops(cacheOptions);
    if (options.json) {
      console.log(JSON.stringify(data, null, 2));
      return 0;
    }
    console.log(`缓存文件：${data.path}`);
    console.log(`更新时间：${data.updatedAt || '（还没有写入过）'}`);
    if (!data.shops.length) {
      console.log('本地还没有店铺缓存。运行 node app/shops/cli.mjs import 导入。');
    }
    for (const shop of data.shops) {
      const name = shop.displayName || shop.shopName || shop.key;
      const etsy = shop.shopName && shop.shopName !== name ? `，Etsy ${shop.shopName}` : '';
      console.log(`- ${name}（文件夹 ${shop.folder || name}${etsy}）：${shop.orderCount} 单，最近成功 ${shop.fetchedAt || '未知'}${shop.incomplete ? '（上次读取不完整，已与旧缓存合并）' : ''}`);
    }
    for (const warning of data.warnings) console.log(`! ${warning}`);
    return 0;
  }
  if (command === 'detect') {
    const result = await detect({});
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`检测时间：${result.checkedAt}；发现 ${result.envCount} 个 AdsPower 环境`);
      printShops(result.shops);
      for (const warning of result.warnings) console.log(`! ${warning}`);
    }
    return result.ok ? 0 : 1;
  }
  if (command === 'import' || command === 'refresh') {
    const result = await importOrRefresh({ ...cacheOptions, envId: options.envId });
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      for (const shop of result.shops) {
        const name = shop.displayName || shop.shopName || shop.key;
        if (shop.ok) {
          console.log(`- ${name}（文件夹 ${shop.folder || name}）：${shop.action === 'refreshed' ? '已刷新' : '已导入'} ${shop.orderCount} 单（新增 ${shop.added}，更新 ${shop.updated}，删除 ${shop.removed}${shop.incomplete ? '；读取不完整，已合并旧缓存' : ''}）`);
        } else {
          console.log(`- ${name || shop.envId}：未刷新（${shop.warning}）`);
        }
      }
      for (const warning of result.warnings) console.log(`! ${warning}`);
      console.log(`缓存文件：${result.cachePath}`);
    }
    return result.ok ? 0 : 1;
  }
  throw new Error(`未知命令：${command}`);
}

main().then(code => { process.exitCode = code; }, error => {
  console.error(error.message);
  process.exitCode = 1;
});
