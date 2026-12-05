export function getHealth() {
  return { status: 'ok', service: 'mediconnect-bd-api', timestamp: new Date().toISOString() };
}
