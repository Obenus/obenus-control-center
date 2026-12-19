import os, http.server, threading, ast, importlib.util, pathlib, tempfile, time, unittest, copy, contextlib, io
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[1]
P={v:pathlib.Path(os.environ['NOVA_'+v.replace('.','_')]) if 'NOVA_'+v.replace('.','_') in os.environ else next(ROOT.glob('chat_files/*/obenus-nova-'+v+'.py')) for v in ('1.4.1','1.5.0')}
def load(v):
    s=importlib.util.spec_from_file_location('nova_'+v,P[v]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); return m
n=load('1.5.0')
a=load('1.4.1')
D='cuchilleriasimon.es'
BODY='[security2:error] ModSecurity: Output filter: Response body too large (over limit of 1048576, total not specified). [hostname "www.cuchilleriasimon.es"] [uri "/wp-admin/index.php"]'
AH='[proxy_fcgi:error] AH01075: Error dispatching request to : (passing brigade to output filters)'
WARN='AH01071: Got error PHP Warning: Attempt to read property "post_type" on null in /var/www/vhosts/cuchilleriasimon.es/httpdocs/wp-content/plugins/mobile-css/mc-includes/mc.functions.php on line 159'
def event(line,ts=1000):
    hits=n.web_health_classify_event(line,n.web_health_all_rules({}))
    return dict(domain=D,ts=ts,line=line,rule_ids=[x['id'] for x in hits],rules={x['id']:x for x in hits},component=n._wh_component_from_line(line))
def domain(name=D): return dict(name=name,monitor=True,logs=[],wordpress=False)
def state(domains=None):
    return {'web_health':{'domains':domains or [domain()], 'last_discover':time.time(),'last_logs':1000,'last_http':1000,'baseline_done':True}}
def cycle(s,now=1001,cfg=None,force=None):
    problems={}
    with patch.object(n,'_wh_global_logs',return_value=[]):
        n.run_web_health(dict({'web_health_enabled':True}, **(cfg or {})),s,lambda k,m,t:problems.update({k:dict(message=m,threshold=t)}),{},now=now,force=force)
    return problems
class Audit(unittest.TestCase):
    def test_syntax(self):
        for p in P.values():
            ast.parse(p.read_text(),feature_version=(3,6)); compile(p.read_text(),str(p),'exec')
    def test_existing_functions_preserved(self):
        old={x.name for x in ast.parse(P['1.4.1'].read_text()).body if isinstance(x,ast.FunctionDef)}
        new={x.name for x in ast.parse(P['1.5.0'].read_text()).body if isinstance(x,ast.FunctionDef)}
        self.assertFalse(old-new)
    def test_modsec_pair(self):
        inc=n.web_health_correlate([event(BODY),event(AH,1001)])
        self.assertEqual([x['rule_id'] for x in inc],['corr_modsec_body'])
        self.assertIn('1048576',str(inc[0]['evidence']))
    def test_real_mobile_warning_not_high(self):
        inc=n.web_health_correlate([event(WARN),event(BODY),event(AH,1001)])
        print('REAL INCIDENTS',[(i['rule_id'],i['severity']) for i in inc])
        self.assertEqual([x['rule_id'] for x in inc if x['severity']=='high'],['corr_modsec_body'])
    def test_far_events_not_correlated(self):
        inc=n.web_health_correlate([event(BODY),event(AH,5000)],300)
        self.assertNotIn('corr_modsec_body',[x['rule_id'] for x in inc])
    def test_warning_threshold(self):
        events=n.web_health_correlate([event('PHP Warning: test')])
        self.assertFalse(events)
    def test_access_log_injection(self):
        e=event('192.0.2.1 - - [19/Dec/2026:09:00:00 +0100] "GET /?q=AH01075 HTTP/1.1" 200 15 "-" "-"')
        self.assertFalse(e['rule_ids'])
    def test_tls_word_in_url(self):
        self.assertFalse(event('192.0.2.1 - - [19/Dec/2026:09:00:00 +0100] "GET /tls-guide HTTP/1.1" 200 16')['rule_ids'])
    def test_secrets(self):
        raw='https://example.test/wp-login.php?itsec-hb-token=demo_secret Authorization: Bearer abcsecret Cookie: a=foo; b=bar'
        clean=n.sanitize_web_text(raw,999)
        print('SANITIZED',clean)
        self.assertTrue(all(x not in clean for x in ('demo_secret','abcsecret','b=bar')))
    def setUp(self):
        self.pathpatch=patch.object(n,'_WH_TEST_ALLOW_PREFIXES',(tempfile.gettempdir(),));self.pathpatch.start();self.addCleanup(self.pathpatch.stop)
    def test_baseline_append(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log'; p.write_text('old\n')
            lines,c,b=n.web_health_read_incremental(str(p),{},4096)
            self.assertEqual(lines,[]); self.assertTrue(b)
            with p.open('a') as f:f.write('new\n')
            self.assertEqual(n.web_health_read_incremental(str(p),c,4096)[0],['new'])
    def test_split_line(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log'; p.write_text('')
            _,c,_=n.web_health_read_incremental(str(p),{},4096)
            p.write_text('PHP Fatal error\n')
            l,c,_=n.web_health_read_incremental(str(p),c,5)
            l2,c,_=n.web_health_read_incremental(str(p),c,4096)
            self.assertEqual(l+l2,['PHP Fatal error'])
    def test_symlink_read(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'link'; target=pathlib.Path(d)/'target'; target.write_text('')
            p.symlink_to(target); _,c,_=n.web_health_read_incremental(str(p),{},4096)
            target.write_text('private\n')
            self.assertEqual(n.web_health_read_incremental(str(p),c,4096)[0],[])
    def test_recover_no_fresh_probe(self):
        s=state(); w=s['web_health']; inc=n.web_health_correlate([event(BODY),event(AH,1001)])[0]
        w['incidents']={inc['id']:dict(inc,first_seen=1000,ok_streak=0,count=1)}
        w['http_ok']={D:5}; w['http_domain']={D:{'ok':True}}
        telegram=[]
        s['alerts']={inc['id']:{'message':'test','notified':True,'normal':0}}
        with patch.object(n,'telegram',side_effect=lambda *a,**k:telegram.append(a[1])),patch.object(n,'report_line'):
            for t in (1001,1002):
                p=cycle(s,t); n.apply_alert_transitions({},s,p,t,False)
        print('RECOVERY',len(telegram), 'open',len(w['incidents']))
        self.assertEqual(len(telegram),0)
        self.assertIn(inc['id'],w['incidents'])
    def test_persistent_http_not_cleared_between_probes(self):
        s=state(); w=s['web_health']; w['http_fail']={D:2}; w['http_domain']={D:{'ok':False,'error':'HTTP 500'}}
        k=n.web_health_incident_id('http_local',D); w['incidents']={k:dict(id=k,domain=D,severity='high',title='test',ok_streak=0,rule_id='http_local')}
        self.assertIn(k,cycle(s,1001))
    def test_multiple_urls_one_cycle(self):
        s=state(); bad=dict(ok=False,final_status=500,error='HTTP 500')
        with patch.object(n,'web_health_http_probe',return_value=bad):
            p=cycle(s,1001,{'web_health_extra_urls':{D:['https://'+D+'/extra']}}, {'http':True})
        self.assertNotIn(n.web_health_incident_id('http_local',D),p)
    def test_discovery_coverage(self):
        rows='\n'.join('sample%d.example\tvrt_hst\t0\t/root\tuser\ttrue'%i for i in range(90))
        with patch.object(n,'discover_domain_logs',return_value=[]):
            ds=n.discover_plesk_web_domains({},runner=lambda *a:(0,rows))
        self.assertEqual(len(ds),90)
    def test_discovery_failure_not_empty_success(self):
        with patch.object(n,'discover_domain_logs',return_value=[]):
            ds=n.discover_plesk_web_domains({},runner=lambda *a:(1,'error'))
        self.assertNotEqual(ds,[], 'error indistinguishable from empty inventory')
    def test_s3_preserves_web(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)
            with patch.object(n,'STATE',root/'state.json'),patch.object(n,'STATE_LOCK',root/'lock'):
                n.write_json(n.STATE,{'web_health':{'x':1},'alerts':{'web_a':{}},'acks':{'web_a':True}})
                got=n.persist_state({'web_health':{'x':0},'alerts':{'s3_x':{} }},include_s3=True)
                self.assertEqual(got['web_health'],{'x':1}); self.assertIn('web_a',got['alerts']); self.assertIn('web_a',got['acks'])
    def test_budget(self):
        s=state([domain('sample%d.example'%i) for i in range(8)])
        def slow(*a,**k):time.sleep(.12);return dict(ok=True,final_status=200)
        t=time.monotonic()
        with patch.object(n,'web_health_http_probe',side_effect=slow) as probe:
            cycle(s,1001,{'web_health_max_seconds':.05,'web_health_concurrency':1},{'http':True})
        elapsed=time.monotonic()-t;print('BUDGET',elapsed)
        self.assertLess(elapsed,.3);self.assertGreater(probe.call_count,0)
    def test_redirect_observability(self):
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self,*a):pass
            def do_GET(self):
                if self.path=='/':
                    self.send_response(301);self.send_header('Location','/ok');self.end_headers()
                else:
                    self.send_response(200);self.end_headers();self.wfile.write(b'OK')
        srv=http.server.HTTPServer(('127.0.0.1',0),Handler)
        thread=threading.Thread(target=srv.serve_forever,daemon=True);thread.start()
        try:
            with patch.object(n,'_wh_host_ips',return_value={'127.0.0.1'}):
                r=n.web_health_http_probe('http://127.0.0.1:'+str(srv.server_port)+'/',allow={'127.0.0.1'})
            print('REDIRECT',r)
            self.assertEqual(r['status'],301)
        finally:srv.shutdown();srv.server_close();thread.join()
    def test_log_loss_400_cap(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            s=state([dict(domain(),logs=[str(p)])]);w=s['web_health']
            _,cursor,_=n.web_health_read_incremental(str(p),{},4096)
            w['cursors']={str(p):cursor}
            p.write_text('PHP Fatal error: test\n'+'normal\n'*401)
            with patch.object(n,'_wh_path_allowed',return_value=True):
                probs=cycle(s,1061,force={'logs':True})
            self.assertIn(n.web_health_incident_id('php_fatal',D),probs)
    def test_key_collision(self):
        x='a'*60+'.example.com';y='a'*60+'.example.org'
        self.assertNotEqual(n.web_health_incident_id('php_fatal',x),n.web_health_incident_id('php_fatal',y))
    def test_discovery_fallback_suspension_unknown(self):
        with patch.object(n,'discover_domain_logs',return_value=[]):
            ds=n.discover_plesk_web_domains({},runner=lambda argv,t:(0,'test.example') if '--list' in argv else (1,'sql error'))
        self.assertFalse(ds[0]['monitor'])
    def test_rotation_new_file(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('old\n')
            _,c,_=n.web_health_read_incremental(str(p),{},4096)
            p.rename(p.with_suffix('.1'));p.write_text('new\n')
            self.assertEqual(n.web_health_read_incremental(str(p),c,4096)[0],['new'])
if __name__=='__main__':unittest.main(verbosity=2)
