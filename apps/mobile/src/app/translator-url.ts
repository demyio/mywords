// Local development only until the HTTPS Worker is deployed.
export const translatorUrl = location.protocol === 'http:' &&
  ['localhost', '127.0.0.1'].includes(location.hostname)
  ? 'http://127.0.0.1:8789/translate'
  : '';
