<?php
// Stand-in for the stock update check (dynamix.docker.manager/include/
// DockerUpdate.php). Takes as long as /tmp/fake/secs says, counts its runs,
// prints something the endpoint must swallow, sets $ncsi like the stock code,
// rewrites the status file when online, and dies when /tmp/fake/fatal exists.
file_put_contents('/tmp/fake/runs', ((int)@file_get_contents('/tmp/fake/runs')) + 1);
$ncsi = !file_exists('/tmp/fake/offline');
echo "stock output\n";
sleep((int)(@file_get_contents('/tmp/fake/secs') ?: 3));
if (file_exists('/tmp/fake/fatal')) no_such_function();
if ($ncsi) file_put_contents('/tmp/fake/status.json', '{}');
