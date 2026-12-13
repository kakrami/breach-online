import { safeClientId, safeClientAuth } from './identity.js';
export async function directoryStub(env) {
  return env.DIRECTORY.get(env.DIRECTORY.idFromName('global'));
}
export async function mapLibraryStub(env) {
  return env.MAPS.get(env.MAPS.idFromName('global'));
}
export function mapApiBody(body = {}) {
  return {
    client: safeClientId(body.client),
    auth: safeClientAuth(body.auth),
  };
}
