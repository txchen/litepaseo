import { createServer, type AddressInfo } from "node:net";

export async function findFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

export function isolatedCliEnv(home: string, options: { port?: number } = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.LITEPASEO_DATA_DIR;
  delete env.LITEPASEO_AUTO_LOCAL_HOST;
  delete env.LITEPASEO_LOCAL_LOGIN;
  delete env.LITEPASEO_PORT;
  delete env.LITEPASEO_BIND;
  delete env.LITEPASEO_PUSH_SUBJECT;
  delete env.LITEPASEO_COMPRESSION;
  env.LITEPASEO_HOME = home;
  env.LITEPASEO_BIND = "127.0.0.1";
  if (options.port !== undefined) env.LITEPASEO_PORT = String(options.port);
  return env;
}
