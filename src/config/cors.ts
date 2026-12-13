export function browserOrigins() {
  const origins = new Set<string>();
  if (process.env.FRONTEND_URL)
    origins.add(process.env.FRONTEND_URL.replace(/\/$/, ''));
  if (process.env.NODE_ENV !== 'production') {
    for (const host of ['localhost', '127.0.0.1'])
      for (const port of [4300, 5500]) origins.add(`http://${host}:${port}`);
  }
  return [...origins];
}
