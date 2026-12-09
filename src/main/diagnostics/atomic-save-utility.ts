import { atomicSaveSession } from '../../../scripts/diagnostics-atomic-save.mjs';

const port = process.parentPort;
if (!port) throw new Error('utility_parent_required');
const receive = atomicSaveSession(message => {
  port.postMessage(message);
  if (typeof message === 'object' && message !== null && 'type' in message && message.type !== 'ready') process.exit(0);
});
port.on('message', event => receive(event.data));
