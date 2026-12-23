// GitHub-hosted runners only. Model the Gitea API, then serve an actual local
// repository with Git's smart HTTP protocol. No external OAuth credentials.
import {createServer} from "node:http";
import {execFileSync} from "node:child_process";
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import assert from "node:assert/strict";

export const sql = statement => execFileSync("psql",["-XAt","-v","ON_ERROR_STOP=1","-d","panel_fixture","-c",statement],{encoding:"utf8"}).trim();

export async function provider() {
  assert.equal(process.env.RUNNER_ENVIRONMENT,"github-hosted");
  const root = process.env.RUNNER_TEMP;
  const work = join(root,"source");
  const git = (...args)=>execFileSync("git",["-C",work,...args]);
  execFileSync("git",["init","-q","-b","main",work]);
  git("config","user.email","ci@example.test");
  git("config","user.name","CI");
  writeFileSync(join(work,"Dockerfile"),'FROM busybox:1.37\nCMD ["httpd","-f","-p","8080"]\n');
  git("add","Dockerfile");
  git("commit","-qm","Serve HTTP");
  git("branch","release/ui");
  git("checkout","-qb","broken");
  writeFileSync(join(work,"Dockerfile"),'FROM busybox:1.37\nRUN exit 1\n');
  git("commit","-am","Trigger a build failure");
  git("checkout","-q","main");
  git("clone","-q","--bare",".",join(root,"team","store.git"));
  const repo = {full_name:"team/store",private:true,default_branch:"main",name:"store",owner:{login:"team"}};
  const fixture = createServer(async (req,res)=>{
    const url = new URL(req.url,"http://127.0.0.1");
    const page = Number(url.searchParams.get("page")||1);
    if (url.pathname.startsWith("/api/v1/")) {
      if (req.headers.authorization!=="token disposable-fixture") {res.writeHead(401);res.end("{}");return;}
      res.setHeader("Content-Type","application/json");
      if (url.pathname.endsWith("/user/repos")) {
        res.end(JSON.stringify(page===1?[{full_name:"sample/other",private:false}]:page===2?[repo]:[]));
      } else if (url.pathname.endsWith("/branches")) {
        res.end(JSON.stringify(page===1?[{name:"main"},{name:"broken"},{name:"release/ui"}]:[]));
      } else res.end(JSON.stringify(repo));
      return;
    }
    if (!["/team/store.git/info/refs","/team/store.git/git-upload-pack"].includes(url.pathname)) {
      res.writeHead(404);res.end();return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const out = execFileSync("git",["http-backend"],{
      input:Buffer.concat(chunks),
      env:{PATH:process.env.PATH,GIT_PROJECT_ROOT:root,GIT_HTTP_EXPORT_ALL:"1",PATH_INFO:url.pathname,
        REQUEST_METHOD:req.method,QUERY_STRING:url.search.slice(1),CONTENT_TYPE:req.headers["content-type"]||"",
        HTTP_GIT_PROTOCOL:req.headers["git-protocol"]||"",REMOTE_ADDR:"127.0.0.1"}
    });
    const split=out.indexOf("\r\n\r\n");
    for (const line of out.subarray(0,split).toString().split("\r\n")) {
      const i=line.indexOf(":");
      if (i>0) res.setHeader(line.slice(0,i),line.slice(i+1).trim());
    }
    res.end(out.subarray(split+4));
  });
  await new Promise(resolve=>fixture.listen(3167,"127.0.0.1",resolve));
  sql(`insert into git_provider ("gitProviderId",name,"providerType","createdAt","organizationId","userId")
       select 'fixture-provider','Fixture','gitea',now()::text,organization_id,user_id from member where role='owner' limit 1;
       insert into gitea ("giteaId","giteaUrl","gitProviderId",access_token)
       values ('fixture-account','http://127.0.0.1:3167','fixture-provider','disposable-fixture')`);
  return fixture;
}
