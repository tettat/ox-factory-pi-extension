#!/usr/bin/env node
import { resolve } from 'node:path';
import { setProjectOverview, describeProjectOverview } from './project-overview.mjs';
const args = process.argv.slice(2), arg = name => args[args.indexOf(name) + 1];
if (args.includes('--help')) { console.log('node project-overview-cli.mjs --workers-dir DIR --project ID --worker 负责人 --entry index.html [--title 负责人概览] [--height 650]\n取消挂载使用 --clear；HTML 与资源放在 DIR/project-overviews/<项目ID>/，不支持任意磁盘文件。'); process.exit(0); }
try {
  const workersDir = resolve(args.includes('--workers-dir') ? arg('--workers-dir') : '.pi/workers');
  if (!args.includes('--project') || !args.includes('--worker')) throw Error('必须指定 --project 和 --worker');
  const project = setProjectOverview(workersDir, { project:arg('--project'), worker:arg('--worker'),
    overview:args.includes('--clear') ? null : { entry:args.includes('--entry') ? arg('--entry') : 'index.html',
      title:args.includes('--title') ? arg('--title') : '负责人概览', height:args.includes('--height') ? arg('--height') : 650 } });
  console.log(JSON.stringify({ project:project.id, overview:describeProjectOverview(workersDir, project) }));
} catch(error) { console.error(error.message); process.exitCode=1; }
