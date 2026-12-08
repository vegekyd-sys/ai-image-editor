/** Workspace keys are regional. Restrict the host to the priced Singapore route. */
export function modelStudioSingaporeOrigin(host = process.env.DASHSCOPE_API_HOST ?? ''): string {
  const url = new URL(host.includes('://') ? host : `https://${host}`);
  if (url.protocol !== 'https:' || url.username || url.password || url.port
    || url.search || url.hash || url.pathname !== '/'
    || !/^ws-[a-z0-9-]+\.ap-southeast-1\.maas\.aliyuncs\.com$/.test(url.hostname)) {
    throw new Error('DASHSCOPE_API_HOST must be a Singapore Alibaba workspace API host.');
  }
  return url.origin;
}
