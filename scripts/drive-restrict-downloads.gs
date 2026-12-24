/**
 * NexAIra — turn off Download / Print / Copy for viewers on every file in the
 * portal's Google Drive folders (recordings + notes, including subfolders).
 *
 * Drive does not apply this setting to new uploads automatically, so run this
 * on a timer (see SETUP below) and every daily upload gets locked within the hour.
 *
 * SETUP (once, signed in as the Google account that OWNS the files):
 *  1. Go to https://script.google.com → New project → paste this file.
 *  2. Fill in FOLDER_IDS below.
 *  3. Left sidebar → Services (+) → "Drive API" → Add (keep identifier "Drive").
 *  4. Select function "restrictDownloads" → Run → allow the permissions.
 *  5. Left sidebar → Triggers (clock icon) → Add Trigger:
 *       function: restrictDownloads, event source: Time-driven, Hour timer, Every hour.
 */

const FOLDER_IDS = [
  'PASTE_RECORDINGS_FOLDER_ID_HERE',
  'PASTE_NOTES_FOLDER_ID_HERE',
];

function restrictDownloads() {
  let changed = 0;
  let checked = 0;
  FOLDER_IDS.forEach(function (id) {
    const result = walkFolder_(DriveApp.getFolderById(id));
    changed += result.changed;
    checked += result.checked;
  });
  console.log('Checked ' + checked + ' files, locked ' + changed + ' new ones.');
}

function walkFolder_(folder) {
  let changed = 0;
  let checked = 0;

  const files = folder.getFiles();
  while (files.hasNext()) {
    const file = files.next();
    checked++;
    const meta = Drive.Files.get(file.getId(), {
      fields: 'copyRequiresWriterPermission',
      supportsAllDrives: true,
    });
    if (!meta.copyRequiresWriterPermission) {
      Drive.Files.update({ copyRequiresWriterPermission: true }, file.getId(), null, {
        supportsAllDrives: true,
      });
      changed++;
    }
  }

  const subfolders = folder.getFolders();
  while (subfolders.hasNext()) {
    const result = walkFolder_(subfolders.next());
    changed += result.changed;
    checked += result.checked;
  }

  return { changed: changed, checked: checked };
}
