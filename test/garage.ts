/**
 * U8 integration-test object store (unit-test instructions): a real Garage container
 * (`dxflrs/garage:v2.1.0`, the image Compose pins) set up by the same `deploy/garage-init.ts` the
 * install runs, so tests get a bucket and an access key limited to it. Secrets are generated per
 * container; nothing real is used. One container per test file, stopped by `stop()`.
 */
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { initGarage } from '../deploy/garage-init.ts';

export const GARAGE_IMAGE = 'dxflrs/garage:v2.1.0';
const CONFIG = fileURLToPath(new URL('../deploy/garage.toml', import.meta.url));

export interface GarageInfo {
  /** The S3 address reachable from the test process. */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  container: StartedTestContainer;
  stop(): Promise<void>;
}

export async function startGarage(bucket = 'context-engine'): Promise<GarageInfo> {
  const adminToken = randomBytes(24).toString('hex');
  const container = await new GenericContainer(GARAGE_IMAGE)
    .withEnvironment({
      GARAGE_RPC_SECRET: randomBytes(32).toString('hex'),
      GARAGE_ADMIN_TOKEN: adminToken,
    })
    .withCopyFilesToContainer([{ source: CONFIG, target: '/etc/garage.toml' }])
    .withExposedPorts(3900, 3903)
    .withWaitStrategy(
      Wait.forHttp('/v2/GetClusterStatus', 3903)
        .withHeaders({ authorization: `Bearer ${adminToken}` })
        .forStatusCode(200),
    )
    .start();
  const host = container.getHost();
  const creds = await initGarage({
    adminUrl: `http://${host}:${container.getMappedPort(3903)}`,
    adminToken,
    bucket,
    keyName: 'context-engine',
    capacity: 1_000_000_000,
  });
  return {
    endpoint: `http://${host}:${container.getMappedPort(3900)}`,
    region: 'garage',
    bucket,
    ...creds,
    container,
    stop: async () => void (await container.stop()),
  };
}
