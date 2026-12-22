<?PHP
/* Docker Batch Update - update check endpoint
 *
 * POST starts the stock update check, the one behind the stock "Check for
 * Updates" button (dynamix.docker.manager/include/DockerUpdate.php),
 * unchanged, and answers at once while the check runs on. With many
 * containers a check takes minutes: longer than the web server waits for an
 * answer, and longer than a page may stay open. GET says whether a check
 * runs and how the last one went, so any page, including one opened or
 * reloaded later, can follow it.
 *
 * Both answer with the status of the check, which the stock endpoint does
 * not give:
 *
 *   state       'running'; 'done'; 'failed' when it ended without a result
 *               (its process died); 'none' when no check has run through
 *               this endpoint since the server started.
 *   source      'page' (run by this endpoint, for any page) or 'scheduled'
 *               (the stock scheduled check, which only GET reports).
 *   started_at  when the check started; finished_at when it ended.
 *   online      false when the check found no internet connection. It then
 *               asks no registry and marks the update status of every
 *               container unknown. null when the stock code did not say.
 *   changed     whether the update status file was rewritten, that is
 *               whether any registry was asked.
 *   checked_at  time of the last check afterwards (see LastCheck.php).
 *   now         the server's clock.
 *
 * One check runs at a time: a POST while one runs answers with that one. The
 * running check holds a lock, which the system drops when its process ends,
 * however it ends, so a check that died is never reported as running.
 *
 * The webGUI checks the CSRF token of every POST.
 */
$docroot ??= ($_SERVER['DOCUMENT_ROOT'] ?: '/usr/local/emhttp');
require_once "$docroot/plugins/dynamix.docker.manager/include/DockerClient.php";
require_once "$docroot/plugins/docker.batch.update/include/LastCheck.php";

// In RAM: a reboot ends any check, and clears its record with it.
function dbu_check_dir() {
  return '/tmp/docker.batch.update';
}

// The record of the last check started here, as written.
function dbu_check_read() {
  $s = @json_decode((string)@file_get_contents(dbu_check_dir().'/check.json'), true);
  return is_array($s) && isset($s['state']) ? $s : ['state' => 'none'];
}

// Replaces the record in one step: a reader never sees half of it.
function dbu_check_write($s) {
  $file = dbu_check_dir().'/check.json';
  $tmp = "$file.".getmypid();
  if (@file_put_contents($tmp, json_encode($s)) !== false) @rename($tmp, $file);
}

// Whether a check holds the lock. A shared lock can be had unless it does.
function dbu_check_locked($lock) {
  if (!flock($lock, LOCK_SH | LOCK_NB)) return true;
  flock($lock, LOCK_UN);
  return false;
}

// Takes the lock for a new check: false while a check runs. A page asking for
// the status holds a shared lock for a moment, which is waited out.
function dbu_check_take($lock) {
  for ($i = 0; $i < 50; $i++) {
    if (flock($lock, LOCK_EX | LOCK_NB)) return true;
    if (dbu_check_locked($lock)) return false;
    usleep(20000);
  }
  return false;
}

// The stock scheduled check (dynamix/scripts/notify writes its cron entry).
// The [d] keeps pgrep from matching a shell that runs this very command line.
function dbu_scheduled_running($docroot) {
  exec('pgrep -f '.escapeshellarg("$docroot/plugins/dynamix.docker.manager/scripts/[d]ockerupdate"), $pids);
  return count($pids) > 0;
}

// The status as reported: what the record says, except that a check runs
// exactly while one holds the lock.
function dbu_check_status($lock, $docroot) {
  $s = dbu_check_read();
  if (dbu_check_locked($lock)) {
    // Between taking the lock and writing its record, a check has none yet.
    if ($s['state'] !== 'running') $s = ['state' => 'running', 'started_at' => time()];
    $s['source'] = 'page';
  } elseif (dbu_scheduled_running($docroot)) {
    $s = ['state' => 'running', 'source' => 'scheduled'];
  } elseif ($s['state'] === 'running') {
    // The lock is free but the record was never finished: the process died.
    $s = ['state' => 'failed', 'source' => 'page', 'started_at' => $s['started_at'] ?? 0];
  }
  $s['now'] = time();
  return $s;
}

header('Content-Type: application/json');
header('Cache-Control: no-store');
$dbuMethod = $_SERVER['REQUEST_METHOD'] ?? '';
if ($dbuMethod !== 'POST' && $dbuMethod !== 'GET') {
  http_response_code(405);
  header('Allow: GET, POST');
  die(json_encode(['error' => 'GET or POST only']));
}

if (!is_dir(dbu_check_dir())) @mkdir(dbu_check_dir(), 0755, true);
$dbuLock = @fopen(dbu_check_dir().'/check.lock', 'c');
if (!$dbuLock) {
  http_response_code(500);
  die(json_encode(['error' => 'cannot open '.dbu_check_dir().'/check.lock']));
}

// A POST while a check runs, the scheduled one included, joins it.
if ($dbuMethod === 'GET' || dbu_scheduled_running($docroot) || !dbu_check_take($dbuLock)) {
  $dbuStatus = dbu_check_status($dbuLock, $docroot);
  if ($dbuMethod === 'POST' && $dbuStatus['state'] !== 'running') {
    // Neither started nor joined (pages kept asking for the status all along).
    http_response_code(503);
    $dbuStatus = ['error' => 'try again'];
  }
  die(json_encode($dbuStatus));
}

$dbuRun = ['state' => 'running', 'source' => 'page', 'started_at' => time()];
dbu_check_write($dbuRun);

// Should the check die (a fatal error, a time limit), the record says so
// before the lock is let go. A process killed outright writes nothing, but
// leaves the lock free, which says the same (see dbu_check_status).
$dbuResult = null;
register_shutdown_function(function() use (&$dbuResult, $dbuRun) {
  if ($dbuResult === null) dbu_check_write(array_merge($dbuRun, ['state' => 'failed', 'finished_at' => time()]));
});

// Answer now; the check runs on after the answer has gone. Without PHP-FPM
// there is no way to do that, and the answer waits for the check instead.
ignore_user_abort(true);
set_time_limit(0);
$dbuAnswered = function_exists('fastcgi_finish_request');
if ($dbuAnswered) {
  echo json_encode($dbuRun + ['now' => time()]);
  fastcgi_finish_request();
}

$dbuStatusFile = $dockerManPaths['update-status'];
$dbuBefore = dbu_status_mtime($dbuStatusFile);

// The stock endpoint runs in this script's scope, so the connectivity verdict
// it computes ($ncsi, in every release from 7.0 on) can be read back. Should a
// later release rename it, 'online' stays null and the page goes by 'changed'.
$ncsi = null;
ob_start();
require "$docroot/plugins/dynamix.docker.manager/include/DockerUpdate.php";
ob_end_clean();

$dbuResult = array_merge($dbuRun, [
  'state'       => 'done',
  'finished_at' => time(),
  'online'      => $ncsi === null ? null : (bool)$ncsi,
  'changed'     => dbu_status_mtime($dbuStatusFile) !== $dbuBefore,
  'checked_at'  => dbu_last_check($dbuStatusFile)[0],
]);
dbu_check_write($dbuResult);
if (!$dbuAnswered) echo json_encode($dbuResult + ['now' => time()]);
