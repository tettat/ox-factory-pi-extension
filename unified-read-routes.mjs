// Shared allowlist for local factory clients. The unified gateway deliberately
// does not forward browser traffic, mutations, credentials, or arbitrary paths.
export function isUnifiedCatalogRead(pathname) {
  return pathname === '/api/projects' || pathname === '/api/project-doc'
    || /^\/api\/projects\/[^/]+$/.test(pathname)
    || pathname === '/api/tokens' || pathname === '/api/tokens/trend'
    || pathname === '/api/worker-attention' || pathname === '/api/connectors';
}
