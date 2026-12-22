<?PHP
/* Docker Batch Update - update check endpoint
 *
 * Runs the stock update check, the one behind the stock "Check for Updates"
 * button (dynamix.docker.manager/include/DockerUpdate.php), unchanged, and
 * reports what came of it, which the stock endpoint does not:
 *
 *   online      false when the stock check found no internet connection. It
 *               then asks no registry and marks the update status of every
 *               container unknown. null when the stock code did not say.
 *   changed     whether the update status file was rewritten, that is
 *               whether any registry was asked.
 *   checked_at  modification time of the update status file afterwards.
 *
 * POST only: the check changes the stock update status, and the webGUI
 * checks the CSRF token of every POST.
 */
$docroot ??= ($_SERVER['DOCUMENT_ROOT'] ?: '/usr/local/emhttp');
require_once "$docroot/plugins/dynamix.docker.manager/include/DockerClient.php";

header('Content-Type: application/json');
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
  http_response_code(405);
  header('Allow: POST');
  die(json_encode(['error' => 'POST only']));
}

function dbuStatusTime($file) {
  clearstatcache(true, $file);
  return is_file($file) ? (int)@filemtime($file) : 0;
}

$statusFile = $dockerManPaths['update-status'];
$before = dbuStatusTime($statusFile);

// The stock endpoint runs in this script's scope, so the connectivity verdict
// it computes ($ncsi, in every release from 7.0 on) can be read back. Should a
// later release rename it, 'online' stays null and the page goes by 'changed'.
$ncsi = null;
ob_start();
require "$docroot/plugins/dynamix.docker.manager/include/DockerUpdate.php";
ob_end_clean();

$after = dbuStatusTime($statusFile);
echo json_encode([
  'online'     => $ncsi === null ? null : (bool)$ncsi,
  'changed'    => $after !== $before,
  'checked_at' => $after,
]);
