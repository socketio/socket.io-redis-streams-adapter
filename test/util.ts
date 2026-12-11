import { Server, ServerOptions } from "socket.io";
import { Socket as ServerSocket } from "socket.io/dist/socket";
import { io as ioc, Socket as ClientSocket } from "socket.io-client";
import { createServer } from "http";
import { createAdapter, RedisStreamsAdapterOptions } from "../lib";
import { AddressInfo } from "net";

export function times(count: number, fn: () => void) {
  let i = 0;
  return () => {
    i++;
    if (i === count) {
      fn();
    } else if (i > count) {
      throw new Error(`too many calls: ${i} instead of ${count}`);
    }
  };
}

export function sleep(duration: number) {
  return new Promise((resolve) => setTimeout(resolve, duration));
}

export function shouldNotHappen(done) {
  return () => done(new Error("should not happen"));
}

/**
 * Makes the next call to the given methods fail, like a Redis client does when the connection is closed before the
 * server replies.
 */
export function failNextCall(redisClient: any, methods: string[]) {
  for (const method of methods) {
    const original = redisClient[method];
    if (typeof original !== "function") {
      continue;
    }
    redisClient[method] = () => {
      redisClient[method] = original;
      return Promise.reject(new Error("Socket closed unexpectedly"));
    };
  }
}

const NODES_COUNT = 3;

interface TestContext {
  servers: Server[];
  serverSockets: ServerSocket[];
  clientSockets: ClientSocket[];
  cleanup: () => void;
  ports: number[];
  redisClients: any[];
}

export function setup(
  initRedisClient: () => any,
  serverOptions: Partial<ServerOptions> = {},
  adapterOptions: RedisStreamsAdapterOptions = {}
): Promise<TestContext> {
  const servers = [];
  const serverSockets = [];
  const clientSockets = [];
  const redisClients = [];
  const ports = [];

  return new Promise<TestContext>(async (resolve) => {
    for (let i = 1; i <= NODES_COUNT; i++) {
      const redisClient = await initRedisClient();

      const httpServer = createServer();
      const io = new Server(httpServer, {
        adapter: createAdapter(redisClient, {
          readCount: 1, // return as soon as possible
          ...adapterOptions,
        }),
        ...serverOptions,
      });
      httpServer.listen(() => {
        const port = (httpServer.address() as AddressInfo).port;
        const clientSocket = ioc(`http://localhost:${port}`);

        io.on("connection", async (socket) => {
          clientSockets.push(clientSocket);
          serverSockets.push(socket);
          servers.push(io);
          redisClients.push(redisClient);
          ports.push(port);
        });
      });
    }

    function isReady() {
      return (
        servers.length === NODES_COUNT && clientSockets.length === NODES_COUNT
      );
    }

    while (!isReady()) {
      await sleep(100);
    }

    resolve({
      servers,
      serverSockets,
      clientSockets,
      ports,
      redisClients,
      cleanup: () => {
        servers.forEach((server) => server.close());
        clientSockets.forEach((socket) => socket.disconnect());
        redisClients.forEach((redisClient) => redisClient.quit());
      },
    });
  });
}
