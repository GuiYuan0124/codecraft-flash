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
    const baud=page.locator('#baud');
    const rates=()=>baud.locator('option').evaluateAll(options=>options.map(option=>option.value));
    const locale=await page.evaluate(()=>navigator.language);
    const profiles=JSON.parse(await readFile(path.join(root,'go/targets.json'),'utf8'));
    const l2=profiles.find(profile=>profile.id==='esp-idf/wio-tracker-l2');
    assert.equal(await baud.isEnabled(),true);
    assert.deepEqual(await rates(),['','115200','230400','460800','921600']);
    await page.locator('#advanced summary').click();
    await baud.selectOption('230400');
    await page.locator('#advanced summary').click();
    await page.locator('#localManifest summary').click();
    await page.locator('#targetTemplate').selectOption(l2.id);
    assert.deepEqual(await rates(),l2.bauds.map(String));
    assert.equal(await baud.inputValue(),'230400');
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
    assert.equal(await baud.isDisabled(),true);
    assert.deepEqual(await rates(),['']);
    assert.equal(await page.locator('#configBox').isVisible(),false);
    await page.locator('#example').click();
    assert.equal(await page.locator('#policy').inputValue(),'full-image');
    const base=JSON.parse(await readFile(path.join(root,'examples/watcher.json'),'utf8'));
    assert.equal(await page.locator('#policy option[value="quick-upgrade"]').evaluate(option=>option.disabled),true);
    const upgradeRanges=[{offset:0x10000,length:0x1000}];
    await page.locator('#manifest').fill(JSON.stringify({...base,writePolicy:'quick-upgrade',upgradeRanges}));
    assert.equal(await page.locator('#policy').inputValue(),'full-image');
    assert.equal(await page.locator('#flash').innerText(),'全量烧录');
    await page.locator('#policy').selectOption('quick-upgrade');
    assert.equal(await page.locator('#flash').innerText(),'快速升级');
    assert.match(await page.locator('#plan').innerText(),/其余区域保留/);
    for(const profile of profiles){
      const m={...base,target:profile.id,format:profile.format,sizeBytes:65560,baud:profile.defaultBaud,...(profile.variants.length?{variant:profile.variants[0]}:{})};
      await page.locator('#manifest').fill(JSON.stringify(m));
      assert.match(await page.locator('#plan').textContent(),new RegExp(profile.id));
      assert.deepEqual(await rates(),profile.bauds.map(String));
      assert.equal(await baud.inputValue(),String(m.baud));
      for(const rate of profile.bauds){
        await baud.selectOption(String(rate));
        assert.equal(await page.locator('#export').isEnabled(),true);
        assert.ok((await page.locator('#plan').textContent()).includes(rate.toLocaleString(locale)+' baud'));
      }
      assert.equal(await page.locator('#portMode').inputValue(),profile.transport==='watcher-bottom'?'known':'choose');
    }
    const merged=Buffer.alloc(65560,255);
    for(const offset of [0,65536]){merged[offset]=233;merged[offset+12]=9;merged[offset+13]=0;}
    merged.writeUInt16LE(0x50aa,32768);merged[32770]=0;merged.writeUInt32LE(65536,32772);merged.writeUInt32LE(1048576,32776);
    await page.locator('#manifest').fill(JSON.stringify({...base,target:l2.id,baud:3000000}));
    assert.equal(await baud.isDisabled(),true);
    assert.equal(await page.locator('#export').isDisabled(),true);
    await page.locator('#manifest').fill('');
    assert.deepEqual(await rates(),l2.bauds.map(String));
    await page.locator('#targetTemplate').selectOption('esp-idf/sensecap-indicator');
    await page.locator('#variantTemplate').selectOption('gx');
    await baud.selectOption('460800');
    await page.locator('#image').setInputFiles({name:'fixture.bin',mimeType:'application/octet-stream',buffer:merged});
    await page.locator('#generate').click();
    await page.waitForFunction(()=>{
      const source=document.getElementById('manifest').value;
      return source && JSON.parse(source).variant==='gx';
    });
    assert.equal(JSON.parse(await page.locator('#manifest').inputValue()).baud,460800);
    assert.equal(await page.locator('#flash').isEnabled(),true);
  }finally {if(browser)await browser.close();await new Promise(r=>server.close(r));}
});
