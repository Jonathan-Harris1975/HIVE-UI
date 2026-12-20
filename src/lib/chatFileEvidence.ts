import type { FileEvidence, SourceCitation } from '../types/api'

export function readFileEvidence(value: unknown, sources: SourceCitation[] | undefined): FileEvidence[] {
  if (!Array.isArray(value) || !Array.isArray(sources)) return []
  const indices = new Set<string>()
  const out: FileEvidence[] = []
  for (const row of value.slice(0, 30)) {
    if (!row || typeof row !== 'object') continue
    const { source_index, excerpt, excerpt_start, excerpt_end, chunk_index, preview_truncated } = row
    if (!Number.isInteger(source_index) || source_index < 1 || source_index > sources.length
      || typeof excerpt !== 'string' || !excerpt.trim() || excerpt.length > 720
      || typeof preview_truncated !== 'boolean') continue
    const length = Array.from(excerpt).length
    if (length > 360) continue
    const source = sources[source_index - 1]
    if (!source || typeof source !== 'object') continue
    if ((excerpt_start !== null || excerpt_end !== null)
      && (!Number.isSafeInteger(excerpt_start) || !Number.isSafeInteger(excerpt_end) || excerpt_start < 0 || excerpt_end - excerpt_start !== length)) continue
    if (chunk_index !== null && (!Number.isSafeInteger(chunk_index) || chunk_index < 0)) continue
    const key = JSON.stringify([source_index, excerpt_start, excerpt_end, chunk_index, excerpt])
    if (indices.has(key)) continue
    indices.add(key)
    const label = [source.label, source.object_key].find(label => typeof label === 'string' && label.trim()) ?? 'Attached file'
    out.push({ source_index, excerpt, excerpt_start, excerpt_end, chunk_index, preview_truncated, label: label.slice(0, 240) })
  }
  return out
}
