// Run only with the disposable accounts.py preview and loopback Vite server.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const ticket = process.env.PREVIEW_TICKET;
assert.match(ticket, /^[\w-]{43}$/);
const launcher = fs.readFileSync(__dirname + '/app.mjs');
const server = http.createServer((req, res) => {
  if (process.env.CALC_FIXTURE && ['/calc.mjs','/engine-worker.mjs','/registry.mjs'].includes(req.url)) {
    res.setHeader('Content-Type','text/javascript');
    return res.end(fs.readFileSync(process.env.CALC_FIXTURE + req.url));
  }
  if (req.url === '/app.mjs') {
    res.setHeader('Content-Type', 'text/javascript');
    return res.end(launcher);
  }
  res.setHeader('Content-Type','text/html');
  res.end('<style>body{margin:0}.window-content{height:100vh}</style>');
});

async function run() {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
  try {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:5174/');
    await page.evaluate(async ticket => {
      const {mount} = await import('/app.mjs');
      const session = {public:{name:'bob'}};
      const ctx = {valid:()=>true, files:{request:async (operation,args)=>{
        if (operation!=='launch' || args.resource!=='open-webui' || args.username!=='bob') throw Error('Bad launch');
        return {ticket,origin:'http://127.0.0.1:5187'};
      }}};
      let commands;
      window.codiDesktopCommands = {
        list:()=>commands?.list() ?? [],execute:input=>commands.execute(input)
      };
      window.openCalculator = async () => {
        const {createCommandRegistry} = await import('/registry.mjs');
        commands = createCommandRegistry({currentSubject:()=>'bob',currentSession:()=>session});
        const {mount} = await import('/calc.mjs');
        let open = true;
        const scope = commands.scope({windowId:'1',appId:'calculator',owner:'bob',isOpen:()=>open});
        const calc = mount({commands:scope});
        document.body.append(calc.element);
        window.closeCalculator = () => {open=false;calc.dispose();calc.element.remove();};
      };
      const app = mount({session:()=>session,w:{ownerSub:'bob'},signal:new AbortController().signal,
        storage:{signedInSubject:()=>'bob',accountFileContext:async()=>ctx}});
      document.body.append(app.element);
      await app.ready;
    },ticket);
    const frame=page.frameLocator('iframe');
    await frame.getByText(/CC per 1,000 tokens/).first().waitFor({timeout:120000});
    await frame.locator('#chat-input').click();
    await page.keyboard.type('Test');
    await frame.locator('#send-message-button').click();
    await frame.getByText('Local test reply',{exact:true}).first().waitFor();
    const receipt=frame.locator('summary').filter({hasText:'1 CC'}).first();
    await receipt.click();
    await frame.getByText('Fresh input',{exact:true}).first().waitFor();
    await frame.getByText('Chat · 1 CC',{exact:true}).first().waitFor();
    await page.setViewportSize({width:390,height:844});
    await frame.getByText('Settled · 1 CC',{exact:true}).first().waitFor();
    assert(await frame.locator('body').evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.frames()[1].evaluate(()=>location.reload());
    await receipt.waitFor({timeout:60000});
    if (process.env.CALC_FIXTURE) {
      await page.evaluate(()=>window.openCalculator());
      const send = async message => {
        await frame.locator('#chat-input').click();
        await page.keyboard.type(message);
        await frame.locator('#send-message-button').click();
      };
      await send('Use the open calculator');
      await frame.getByText('Calculator returned 42',{exact:true}).first().waitFor({timeout:16000});
      await frame.getByText('Chat · 3 CC',{exact:true}).first().waitFor({timeout:8000});
      await page.evaluate(()=>window.closeCalculator());
      await send('No tools now');
      await frame.getByText('Chat · 4 CC',{exact:true}).first().waitFor({timeout:8000});
      const upload = frame.locator('input[type=file]').first();
      await upload.setInputFiles({name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from('sample')});
      await frame.getByText('fixture.txt',{exact:true}).first().waitFor({timeout:6000});
      await send('Read the attached test file');
      await frame.getByText('File tools ready',{exact:true}).first().waitFor({timeout:10000});
      console.log('PASS upload-only tools');
      console.log('PASS calculator command, result, two metered rounds, close and plain chat');
    }
    console.log('PASS desktop launcher, chat, expandable receipt, phone width and refresh');
  } finally {await browser.close();}
}
server.listen(5174,'127.0.0.1',()=>run().finally(()=>server.close()));
