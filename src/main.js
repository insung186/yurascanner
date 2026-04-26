#!/usr/bin/env node

const puppeteer = require('puppeteer');

const MainModule = require('./modules/main-module'),
     PageWrapper = require('./common-utils/page-wrapper'),
     { setupCoverage } = require('./coverage'),
     { program } = require('commander');


(async () => {
    // Parse command line arguments
    program
        .argument('url', 'url of the web application to crawl')
        .option('--headless', 'start Chrome in headless mode')
        .option('--debug', 'activate debug mode')
        .option('--manual', 'provide commands yourself instead of an LLM')
        .option('--clipboard', 'copy LLM prompt to clipboard automatically (only in manual mode)')
        .option('--gpt4', 'use gpt-4 instead of the default gpt-3.5-turbo')
        .option('--gpt4vision', 'use the gpt-4 vision preview API')
        .option('--screenshot', 'take a screenshot of every step')
        .option('--autotask', 'generate tasks automatically')
        .option('--autotask-only', 'exit after autotask generation')
        .option('--no-attack', 'skip the attack phase after the crawl')
        .option('--openemr-fix', 'fix a login-related issue occurring in OpenEMR')
        .option('--orangehrm-fix', 'fix a load issue occurring in OrangeHRM')
        .option('-m, --model <modelname>','model name to use')
        .option('-me, --model-endpoint <url>', 'specify a custom OpenAI-compatible model endpoint to use', null)
        .option('-w, --context-window <tokens>', 'specify a custom LLM context window limit which is obeyed', 8192)
        .option('-a, --run-attack <filepath>', 'attack the forms from a file')
        .option('-t, --timeout <mins>', 'timeout after which the entire scan stops (in minutes)')
        .option('-c, --crawl-timeout <mins>', 'timeout after which the crawling phase stops (in minutes)')
        .option('-u, --username <user>', 'log in with the specified username')
        .option('-p, --password <pass>', 'log in with the specified password')
        .option('-f, --taskfile <filepath>', 'use a custom task file instead of /input/default-tasks.txt')
        .option('-e, --eval <jsfile>', 'evaluate the crawler\'s performance using custom JS tests')
        .option('--coverage', 'instrument same-host JS with istanbul and collect coverage')
        .option('--coverage-output <dir>', 'output directory for coverage data', '.nyc_output')
        .option('--coverage-port <port>', 'TCP port for the local coverage sink', '9753')
        .option('--coverage-host <hosts>', 'extra hostnames to instrument (comma-separated)')
        .option('--coverage-exclude <patterns>', 'extra regex patterns to skip (comma-separated), applied ON TOP of the built-in defaults')
        .option('--coverage-no-default-excludes', 'disable the built-in exclude defaults (CSS, /node_modules/, /@vite/, ...)')
        .option('--allow-cross-host-scripts', 'allow cross-host script requests during coverage scans')
        .option('--block-cross-host-images', 'block cross-host image requests during coverage scans')
        .option('--coverage-verbose', 'verbose logging of coverage interception')
        .parse();

    // Holds the coverage handle once --coverage is enabled, so that the
    // timeout / final shutdown paths can flush and save.
    let coverage = null;

    // Unified shutdown path used by the timeout, error handlers and normal
    // end of the crawl. Idempotent.
    let shuttingDown = false;
    async function shutdown(exitCode = 0, reason = '') {
        if (shuttingDown) return;
        shuttingDown = true;
        if (reason) {
            console.log('[' + new Date().toISOString() + ']', reason);
        }
        if (coverage) {
            try { await coverage.flushAndSave(); } catch (e) { console.warn('[coverage] flush failed:', e.message); }
            try { await coverage.teardown();    } catch (_) {}
        }
        process.exit(exitCode);
    }

    // Setup timeout after which the crawler is terminated
    if (program.opts().timeout !== undefined) {
        console.log('Setting timeout to', program.opts().timeout, 'minutes.')
        setTimeout(() => {
            shutdown(0, 'Scanning timeout was reached! The process is stopped...');
        }, 1000 * 60 * program.opts().timeout);
    }

    // Method for creating a new browser
    const setupBrowser = async () => {
        const browser = await puppeteer.launch({
            headless: Boolean(program.opts().headless),
            args: ['--no-sandbox', '--disable-dev-shm-usage'],
            defaultViewport: {
                width:1920,
                height:1080
            }
        });
        const page = (await browser.pages())[0];
        const cdp = await page.target().createCDPSession();
        return {browser, page, cdp}
    }

    // Initialize page wrapper
    let startUrl = program.args[0];
    let { browser, page } = await setupBrowser();

    // Create a separate page for the evaluation module (if activated)
    let evalPage;
    if (program.opts().eval) {
        await browser.newPage();
        evalPage = (await browser.pages())[1];
        await page.bringToFront();  // Bring the original crawling tab back to front
    }

    // Immediately close newly created tabs
    browser.on('targetcreated', async (target) => {
        const page = await target.page();
        if (page) page.close();
    });

    let pageWrapper = new PageWrapper(browser, page, evalPage, startUrl);

    // Enable istanbul coverage collection if requested. This must run BEFORE
    // any page.setRequestInterception() call so the CDP Fetch interceptor owns
    // the target's Fetch domain exclusively.
    if (program.opts().coverage) {
        const extraHostnames = (program.opts().coverageHost || '')
            .split(',').map(s => s.trim()).filter(Boolean);

        // Parse extra regex patterns to exclude. Each comma-separated chunk
        // is compiled as a case-insensitive RegExp. Invalid patterns are
        // reported and then skipped.
        const extraExcludePatterns = (program.opts().coverageExclude || '')
            .split(',').map(s => s.trim()).filter(Boolean)
            .map(p => {
                try { return new RegExp(p, 'i'); }
                catch (e) {
                    console.warn(`[coverage] ignoring invalid --coverage-exclude pattern ${JSON.stringify(p)}: ${e.message}`);
                    return null;
                }
            })
            .filter(Boolean);

        coverage = await setupCoverage(browser, page, {
            startUrl,
            outputDir: program.opts().coverageOutput,
            extraHostnames,
            port: Number(program.opts().coveragePort),
            verbose: Boolean(program.opts().coverageVerbose),
            restrictCrossHostNavigation: true,
            allowCrossHostScripts: Boolean(program.opts().allowCrossHostScripts),
            blockCrossHostImages: Boolean(program.opts().blockCrossHostImages),
            // null -> keep built-in defaults; [] -> disable them.
            excludePatterns: program.opts().coverageNoDefaultExcludes ? [] : null,
            extraExcludePatterns,
        });

        // Tell the page wrapper to skip its own setRequestInterception (the
        // CDP interceptor already handles cross-host navigation abort), and
        // to let coverage re-attach whenever a page is recreated.
        pageWrapper.skipPuppeteerRequestInterception = true;
        pageWrapper.onPageReplaced = async (newPage) => {
            await coverage.attachToPage(newPage);
        };
        pageWrapper.onCoverageFlush = async () => {
            await coverage.flushFromPages();
        };

        if (evalPage) {
            await coverage.attachToPage(evalPage);
        }
    }

    // Make sure Ctrl+C / fatal errors still flush coverage.
    process.on('SIGINT',  () => shutdown(130, 'SIGINT received'));
    process.on('SIGTERM', () => shutdown(143, 'SIGTERM received'));
    process.on('uncaughtException', (err) => {
        console.error('[!] uncaughtException:', err);
        shutdown(1, 'uncaughtException -> shutdown');
    });

    // Initialize modules
    let mainModule = new MainModule(pageWrapper, startUrl);

    // Start crawling
    await mainModule.crawl();
    await shutdown(0);
})();
