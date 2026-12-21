// Internal, inherited Node IPC only. This is an explicit, versioned allowlist;
// never expose an arbitrary property lookup, close(), or a backend handle.
export const protocol = 1;
export const methods = Object.freeze([
  'listWorkers', 'listAllWorkers', 'getJob', 'status',
  'submit', 'cancel', 'edit', 'promote', 'uploadAttachment',
  'getModelSwitch', 'getModelSwitchStatus', 'cancelModelSwitch', 'requestModelSwitch',
  'listInbox', 'sendMessage', 'assignTask', 'remoteCommand', 'remoteResult',
]);
export const reads = new Set(['listWorkers','listAllWorkers','getJob','status','getModelSwitch','getModelSwitchStatus','listInbox']);
export const publicJob = job => job && ({
  id:job.id, worker:job.worker, status:job.status, steerDelivery:job.steerDelivery,
  errorMessage:job.errorMessage, error:job.error, jobFile:job.jobFile, eventFile:job.eventFile,
});
