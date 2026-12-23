import { parentPort } from 'node:worker_threads';
import { Laya } from '@receptron/laya';

// The Laya model in a thread of its own. Loading it takes half a minute and a decision up to some seconds of pure
// computing, and the server must keep answering meanwhile.
const engine = await Laya.load();
parentPort.on('message', async ({ id, args }) => {
  try { parentPort.postMessage({ id, data:await engine.systemOne(...args) }); }
  catch (error) { parentPort.postMessage({ id, error:error.message }); }
});
parentPort.postMessage({ ready:true });
