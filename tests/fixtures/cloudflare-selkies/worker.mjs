import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { runPrivateProbe, stop } from "./probe.mjs";

const SINGLETON = "single-offline-synthetic-probe-v1";

export default class SelkiesProbeBinding extends WorkerEntrypoint {
  fetch() {
    return new Response(null, { status: 404 });
  }

  // Available only to a separately authorised, private Worker service binding.
  // No URL, browser input, asset fetch, stream, user credentials or admin access.
  runSyntheticProbe() {
    if (this.env.SELKIES_SYNTHETIC_PROBE !== "on") return { outcome: "disabled" };
    return this.env.OFFLINE_SELKIES.getByName(SINGLETON).runSyntheticProbe();
  }
}

export class OfflineSelkies extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    if (ctx.container?.running) {
      ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(30000));
    }
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS probe (slot INTEGER PRIMARY KEY CHECK (slot = 1), deadline INTEGER NOT NULL)",
    );
  }

  runSyntheticProbe() {
    return runPrivateProbe(this.ctx, this.env.SELKIES_SYNTHETIC_PROBE);
  }

  async alarm() {
    const lease = this.ctx.storage.sql.exec("SELECT deadline FROM probe WHERE slot = 1").toArray()[0];
    if (lease && Date.now() < lease.deadline) {
      await this.ctx.storage.setAlarm(lease.deadline);
      return;
    }
    await stop(this.ctx.container);
  }
}
