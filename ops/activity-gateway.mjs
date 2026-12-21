import {createServer} from 'node:http';
import {readVideoActivities} from '../server/video-activities.js';

const file = process.env.PERF_ACTIVITY_CONFIG;
if (!file) throw Error('Missing PERF_ACTIVITY_CONFIG');
readVideoActivities(file);
createServer((req,res) => {
  const [path,query] = req.url.split('?',2);
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization, Cache-Control, Pragma');
  res.setHeader('Access-Control-Allow-Methods','GET, HEAD, OPTIONS');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Type','application/json; charset=utf-8');
  if (path !== '/perf/activities.json') return res.writeHead(404).end();
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end();
  const now = Date.now();
  try {
    const params = new URLSearchParams(query);
    const activities = readVideoActivities(file, now, params.get('history') === '1', params.get('self') === '1');
    res.end(JSON.stringify({ok:true,now,activities}));
  } catch {
    res.writeHead(503).end(JSON.stringify({ok:false,error:'ACTIVITIES_UNAVAILABLE'}));
  }
}).listen(Number(process.env.PORT || 13248),'127.0.0.1');
