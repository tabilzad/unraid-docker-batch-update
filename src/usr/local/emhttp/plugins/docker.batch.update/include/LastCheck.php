<?PHP
/* Docker Batch Update - time of the last update check (helpers, no output)
 *
 * The stock code keeps no record of when the update check last ran. The
 * closest thing is the modification time of its update status file, which
 * every check rewrites. But every container update rewrites it as well (the
 * stock updater records the digest it pulled), so right after an update run
 * the file's age says "just checked" when no check ran.
 *
 * After each update run it follows, the page therefore leaves a note: "the
 * status file as it is now (mtime M) was written by an update; the last check
 * before that was at T". While the file still has mtime M, T is the time of
 * the last check. Whatever rewrites the file next (a check from any page or
 * from the scheduler, another update) changes its mtime, and the note stops
 * applying on its own.
 *
 * The note lives with the plugin's files on the flash drive, so it survives a
 * reboot, and is written at most once per update run.
 */

function dbu_last_check_note_file() {
  return '/boot/config/plugins/docker.batch.update/last-check.json';
}

function dbu_status_mtime($statusFile) {
  clearstatcache(true, $statusFile);
  return is_file($statusFile) ? (int)@filemtime($statusFile) : 0;
}

// [time of the last update check (0 = never), mtime of the status file]
function dbu_last_check($statusFile) {
  $mtime = dbu_status_mtime($statusFile);
  $note = @json_decode((string)@file_get_contents(dbu_last_check_note_file()), true);
  if ($mtime && is_array($note) && (int)($note['mtime'] ?? -1) === $mtime) {
    return [max(0, (int)($note['checked_at'] ?? 0)), $mtime];
  }
  return [$mtime, $mtime];
}

// Records that the status file, as it is now, was last written by an update
// and that the last check before that was at $checkedAt (0 = never). Refused
// when the file has changed since the page looked at it ($mtime).
function dbu_note_update($statusFile, $mtime, $checkedAt) {
  if (!$mtime || $mtime !== dbu_status_mtime($statusFile) || $checkedAt < 0 || $checkedAt > $mtime) return false;
  $file = dbu_last_check_note_file();
  if (!is_dir(dirname($file))) @mkdir(dirname($file), 0755, true);
  return @file_put_contents($file, json_encode(['mtime' => $mtime, 'checked_at' => $checkedAt])) !== false;
}
