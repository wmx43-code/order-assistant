// Shared only by workbench browser clients. AdsPower owns its per-profile ports.
export let dedicatedPort = 9222;

export function setDedicatedPort(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError('专用浏览器端口必须是 1 到 65535 之间的整数');
  }
  dedicatedPort = port;
}
