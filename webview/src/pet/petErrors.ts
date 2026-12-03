/**
 * 宠物导入错误码 → i18n key（ZIP/清单/图片各归一类，具体码不直接暴露给用户）。
 */
const GROUPS: Record<string, string> = {
  empty: 'empty',
  too_large: 'tooLarge',
  bad_zip: 'badZip',
  zip64: 'badZip',
  encrypted: 'badZip',
  unsupported_method: 'badZip',
  bad_ratio: 'badZip',
  too_many_entries: 'badZip',
  extra_entries: 'badZip',
  bad_layout: 'badZip',
  unsafe_path: 'badZip',
  duplicate_entry: 'badZip',
  symlink: 'badZip',
  crc_mismatch: 'badZip',
  size_mismatch: 'badZip',
  bad_deflate: 'badZip',
  unsupported_deflate: 'oldBrowser',
  bad_json: 'badManifest',
  manifest_not_object: 'badManifest',
  proto_key: 'badManifest',
  unknown_manifest_key: 'badManifest',
  manifest_conflict: 'badManifest',
  manifest_bad_field: 'badManifest',
  unsafe_sheet_path: 'badManifest',
  bad_sprite_version: 'badManifest',
  manifest_atlas_mismatch: 'badManifest',
  bad_atlas: 'badManifest',
  bad_image: 'badImage',
  animated_image: 'animated',
  format_mismatch: 'format',
  limit: 'limit',
  space: 'space',
  not_found: 'notFound',
  asset_fetch_failed: 'asset',
  asset_missing: 'asset',
}

export function petImportErrorKey(code: string): string {
  return `input.pet.errors.${GROUPS[code] ?? 'unknown'}`
}