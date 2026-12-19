export const restrictedCapabilityPath = '/v1/system/restricted-workspace/capability'

export function restrictedOffReason(value: unknown): 'processor_unverified' | 'policy_unavailable' {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'policy_unavailable'
  const { schema, enabled, mode, reason } = value as Record<string, unknown>
  return schema === 'restricted-workspace/v1' && enabled === false && mode === 'off' && reason === 'processor_unverified'
    ? 'processor_unverified'
    : 'policy_unavailable'
}
