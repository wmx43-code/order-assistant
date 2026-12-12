// A slot owns its search and production tabs until the whole operation settles.
// Same-order pages stay in order. Downloads also share browser-level CDP state.
export function createCanvaScheduler(limit = 3) {
  const slots = Array.from({length:limit}, (_,id) => ({id, busy:false}));
  const queue = [];
  const active = new Set();
  let downloading = false;

  function pump() {
    while (slots.some(slot => !slot.busy)) {
      const index = queue.findIndex(job => !active.has(job.key) && !(job.download && downloading));
      if (index < 0) return;
      const [job] = queue.splice(index,1);
      job.signal?.removeEventListener('abort',job.cancel);
      const slot = slots.find(slot => !slot.busy && slot.key === job.key) ?? slots.find(slot => !slot.busy);
      slot.busy = true;
      slot.key = job.key;
      active.add(job.key);
      if (job.download) downloading = true;
      void run(job,slot);
    }
  }

  async function run(job,slot) {
    try {
      job.signal?.throwIfAborted();
      job.resolve(await job.work(slot.id));
    } catch (error) {
      job.reject(error);
    } finally {
      slot.busy = false;
      active.delete(job.key);
      if (job.download) downloading = false;
      pump();
    }
  }

  return (key,signal,work,{download=false}={}) => new Promise((resolve,reject) => {
    signal?.throwIfAborted();
    const job = {key:String(key), signal, work, download, resolve, reject};
    job.cancel = () => {
      const index = queue.indexOf(job);
      if (index >= 0) queue.splice(index,1);
      reject(signal.reason);
    };
    signal?.addEventListener('abort',job.cancel,{once:true});
    queue.push(job);
    pump();
  });
}
