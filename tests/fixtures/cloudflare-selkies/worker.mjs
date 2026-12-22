import { DurableObject, WorkflowEntrypoint } from "cloudflare:workers";
import { runPrivateProbe, stop } from "./probe.mjs";
import { invokeCompatibilityWorkflow } from "./invoke.mjs";

const SINGLETON = "single-offline-synthetic-probe-v1";

export default {
  fetch() {
    return new Response(null, { status: 404 });
  },
};

export class OfflineSelkiesCompatibilityWorkflow extends WorkflowEntrypoint {
  run(event, step) {
    return invokeCompatibilityWorkflow(this.env, event, step, () =>
      this.env.OFFLINE_SELKIES.getByName(SINGLETON).runSyntheticProbe(),
    );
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
