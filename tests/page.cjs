const test=require('node:test');
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT || 'playwright-core');
const root=path.resolve(__dirname,'..');
test('Pasted deployment JSON, local configuration import/edit/export and partial plan',async()=>{
  const server=http.createServer(async(req,res)=>{
    const route={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript']}[req.url];
    if(!route){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',route[1]);res.end(await readFile(path.join(root,'dist/site',route[0])));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  let browser;
  try{
    browser=await chromium.launch({channel:'chrome',headless:true});
    const page=await browser.newPage();
    await page.goto('http://127.0.0.1:'+server.address().port);
    const paste=await readFile(path.join(root,'examples/typed-form-deployment.json'),'utf8');
    await page.locator('#manifest').fill(paste);
    assert.equal(await page.locator('#fields input').count(),4);
    await page.locator('#configFile').setInputFiles({name:'settings.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({
      api_token:'test-only',wifi_ssid:'00123',wifi_password:'test-only',report_interval_s:90}))});
    await page.waitForFunction(()=>document.querySelector('[data-key="report_interval_s"]').value==='90');
    assert.equal(await page.locator('[data-key=wifi_ssid]').inputValue(),'00123');
    assert.equal(await page.locator('[data-key=api_token]').getAttribute('type'),'password');
    await page.locator('[data-key=report_interval_s]').fill('120');
    const download=page.waitForEvent('download');await page.locator('#exportValues').click();
    const exported=JSON.parse(await readFile(await (await download).path(),'utf8'));
    assert.equal(exported.report_interval_s,120);assert.equal(exported.wifi_ssid,'00123');
    await page.locator('#advanced summary').click();
    await page.locator('#policy').selectOption('selected-ranges');
    await page.locator('#ranges').fill('0x410000 0x40000');
    await page.locator('#baud').selectOption('2000000');
    const saved=page.waitForEvent('download');await page.locator('#export').click();
    const manifest=JSON.parse(await readFile(await (await saved).path(),'utf8'));
    assert.equal(manifest.baud,2000000);assert.deepEqual(manifest.ranges,[{offset:4259840,length:262144}]);
    assert.equal(JSON.stringify(manifest).includes('test-only'),false);
    await page.locator('#ranges').fill('0x410001 8');
    assert.equal(await page.locator('#export').isDisabled(),true);
    await page.locator('#manifest').fill('{malformed');
    assert.equal(await page.locator('#flash').isDisabled(),true);
    assert.equal(await page.locator('#configBox').isVisible(),false);
    await page.locator('#example').click();
    assert.equal(await page.locator('#policy').inputValue(),'full-image');
    const base=JSON.parse(await readFile(path.join(root,'examples/watcher.json'),'utf8'));
    const profiles=JSON.parse(await readFile(path.join(root,'go/targets.json'),'utf8'));
    for(const profile of profiles){
      const m={...base,target:profile.id,sizeBytes:65560,baud:profile.defaultBaud,...(profile.variants.length?{variant:profile.variants[0]}:{})};
      await page.locator('#manifest').fill(JSON.stringify(m));
      assert.match(await page.locator('#plan').textContent(),new RegExp(profile.id));
      assert.deepEqual(await page.locator('#baud option').evaluateAll(opts=>opts.map(o=>Number(o.value))),profile.bauds);
      assert.equal(await page.locator('#portMode').inputValue(),profile.transport==='watcher-bottom'?'known':'choose');
    }
    const merged=Buffer.alloc(65560,255);
    for(const offset of [0,65536]){merged[offset]=233;merged[offset+12]=9;merged[offset+13]=0;}
    merged.writeUInt16LE(0x50aa,32768);merged[32770]=0;merged.writeUInt32LE(65536,32772);merged.writeUInt32LE(1048576,32776);
    await page.locator('#localManifest summary').click();
    await page.locator('#targetTemplate').selectOption('esp-idf/sensecap-indicator');
    await page.locator('#variantTemplate').selectOption('gx');
    await page.locator('#image').setInputFiles({name:'fixture.bin',mimeType:'application/octet-stream',buffer:merged});
    await page.locator('#generate').click();
    await page.waitForFunction(()=>JSON.parse(document.getElementById('manifest').value).variant==='gx');
    assert.equal(await page.locator('#flash').isEnabled(),true);
  }finally {if(browser)await browser.close();await new Promise(r=>server.close(r));}
});
