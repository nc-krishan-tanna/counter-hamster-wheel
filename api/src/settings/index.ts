/**
 * OrgSettings (U2): organisation settings, presets, the contrast check and the Admin activity
 * record. Other modules import only from this file (C7 lint rule).
 */
export {
  activityAbout,
  insertActivity,
  listActivity,
  type Settings,
  type SettingsPatch,
} from './repo.ts';
export {
  contrastRatio,
  readContentPolicy,
  readPersonalDataSetting,
  readSettings,
  saveSettings,
} from './service.ts';
