export const WORKFLOW_NAME = "hive-selkies-offline-compatibility";
export const INSTANCE_ID = "selkies-compatibility-v1";

export async function invokeCompatibilityWorkflow(env, event, step, probe) {
  if (env.SELKIES_SYNTHETIC_PROBE !== "on") return { outcome: "disabled" };
  if (event?.workflowName !== WORKFLOW_NAME || event.instanceId !== INSTANCE_ID || event.schedule) {
    return { outcome: "unrecognised-invocation" };
  }
  const payload = event.payload;
  if (payload != null &&
      (typeof payload !== "object" || Array.isArray(payload) || Object.keys(payload).length !== 0)) {
    return { outcome: "unexpected-payload" };
  }
  return await step.do("Run one private synthetic compatibility probe", {
    retries: { limit: 0, delay: "1 second" },
    timeout: "3 minutes",
  }, async () => await probe());
}
