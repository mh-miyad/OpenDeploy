#!/usr/bin/env bash
# Coolify answers its API only after it was turned on, and limits it to 200 requests a minute.
[ "$1" = coolify ] || exit 0
cd /data/coolify/source || exit 1
grep -q API_RATE_LIMIT .env || echo API_RATE_LIMIT=100000000 >> .env
docker compose --env-file .env -f docker-compose.yml -f docker-compose.prod.yml up -d --force-recreate coolify
for _ in $(seq 90); do curl -fs -m 3 -o /dev/null localhost:8000/api/health && break; sleep 1; done
cat > /tmp/t.php <<'P'
$s=App\Models\InstanceSettings::get(); $s->is_api_enabled=true; $s->save();
App\Models\Team::query()->update(["show_boarding"=>false]);
$u=App\Models\User::find(0) ?? App\Models\User::first(); $t=$u->teams()->first(); session(['currentTeam'=>$t]);
for($i=App\Models\Project::count();$i<11;$i++){ App\Models\Project::create(['name'=>"Project $i",'description'=>'Same data in all','team_id'=>$t->id]); }
echo "TOKEN=".$u->createToken('bench',['*'])->plainTextToken."\n"; echo "projects ".App\Models\Project::count()."\n";
P
docker cp -q /tmp/t.php coolify:/tmp/t.php
docker exec coolify sh -c 'cd /var/www/html && php artisan tinker --execute="$(cat /tmp/t.php)"' > /tmp/cool.out 2>&1
sed -n 's/^.*TOKEN=//p' /tmp/cool.out | tr -d '\n' > /tmp/stage/token
sed 's/TOKEN=.*/TOKEN=(hidden)/' /tmp/cool.out | tail -5
