// Push is deliberately not configured in this hosting target. Do not bundle
// the Node-only VAPID driver into the Worker or pretend notifications work.
export default {
  setVapidDetails() { throw Error('PUSH_NOT_CONFIGURED'); },
  sendNotification() { throw Error('PUSH_NOT_CONFIGURED'); },
};
