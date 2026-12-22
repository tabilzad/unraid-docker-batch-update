<?PHP
/* Docker Batch Update - note that an update run rewrote the update status file
 *
 * Called by the page after an update run it followed, so "Last check" keeps
 * showing the time of the last check rather than of the update. See
 * LastCheck.php for how the note is used.
 *
 * POST only; the webGUI checks the CSRF token of every POST.
 */
$docroot ??= ($_SERVER['DOCUMENT_ROOT'] ?: '/usr/local/emhttp');
require_once "$docroot/plugins/dynamix.docker.manager/include/DockerClient.php";
require_once "$docroot/plugins/docker.batch.update/include/LastCheck.php";

header('Content-Type: application/json');
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
  http_response_code(405);
  header('Allow: POST');
  die(json_encode(['error' => 'POST only']));
}

$ok = dbu_note_update($dockerManPaths['update-status'], (int)($_POST['mtime'] ?? 0), (int)($_POST['checked_at'] ?? -1));
echo json_encode(['ok' => $ok]);
