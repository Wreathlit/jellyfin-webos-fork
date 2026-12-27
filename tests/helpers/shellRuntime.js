const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..', '..');

// The page controls load order. The webOSTV SDK is supplied by the fake below.
const html = fs.readFileSync(path.join(root, 'frontend', 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
const SHELL_FILES = Array.from(
    html.matchAll(/<script\b[^>]*\ssrc\s*=\s*["'](?:\.\/)?(js\/[^"']+)["']/gi),
    ([, src]) => 'frontend/' + src
);
const scripts = SHELL_FILES.map(file => {
    const filename = path.join(root, file);
    return new vm.Script(fs.readFileSync(filename, 'utf8'), { filename });
});

function addEventTarget(target) {
    const listeners = {};

    target.addEventListener = function (type, listener) {
        listeners[type] = listeners[type] || [];
        if (listeners[type].indexOf(listener) === -1) {
            listeners[type].push(listener);
        }
    };
    target.removeEventListener = function (type, listener) {
        if (!listeners[type]) {
            return;
        }
        listeners[type] = listeners[type].filter(function (candidate) {
            return candidate !== listener;
        });
    };
    target.dispatchTestEvent = function (type, event) {
        const currentListeners = (listeners[type] || []).slice();
        for (const listener of currentListeners) {
            listener(event || {});
        }
    };

    return target;
}

function createContentDocument(href) {
    const scripts = [];
    const documentListeners = {};

    function appendChild(node) {
        if (node && node.type === 'text/javascript') {
            scripts.push(node.text);
        }
        return node;
    }

    return {
        location: { href: href },
        readyState: 'complete',
        head: { appendChild: appendChild },
        body: { appendChild: appendChild },
        documentElement: { appendChild: appendChild },
        createElement() {
            return {};
        },
        addEventListener(type, listener) {
            documentListeners[type] = listener;
        },
        removeEventListener(type, listener) {
            if (documentListeners[type] === listener) {
                delete documentListeners[type];
            }
        },
        injectedScripts: scripts
    };
}

function extractBridgeToken(contentDocument) {
    const prefix = 'window.WebOSBridgeToken = ';
    const tokenScript = contentDocument.injectedScripts.find(function (script) {
        return script.indexOf(prefix) === 0;
    });

    assert(tokenScript, 'handoff should inject a per-document bridge token');
    return JSON.parse(tokenScript.substring(prefix.length, tokenScript.length - 1));
}

function createFakeElement(tagName) {
    return {
        tagName: tagName,
        children: [],
        className: '',
        innerText: '',
        style: {},
        attributes: {},
        appendChild(child) {
            this.children.push(child);
            return child;
        },
        removeChild(child) {
            const index = this.children.indexOf(child);
            if (index !== -1) {
                this.children.splice(index, 1);
            }
            return child;
        },
        setAttribute(name, value) {
            this.attributes[name] = value;
        },
        getAttribute(name) {
            return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
        },
        querySelector(selector) {
            for (const child of this.children) {
                const matches = selector.charAt(0) === '.'
                    ? child.className === selector.slice(1)
                    : child.tagName === selector;
                if (matches) {
                    return child;
                }

                const nested = child.querySelector ? child.querySelector(selector) : null;
                if (nested) {
                    return nested;
                }
            }
            return null;
        }
    };
}

function loadShell({ realAjax = false } = {}) {
    const timers = [];
    const clearedTimers = [];
    const intervals = [];
    const clearedIntervals = [];
    const xhrRequests = [];
    const ajaxRequests = [];
    const subscriptions = [];
    const serverList = createFakeElement('ul');
    const contentWindow = addEventTarget({});
    const contentFrame = addEventTarget({
        contentWindow: contentWindow,
        contentDocument: createContentDocument('about:blank'),
        style: {},
        src: '',
        focusCalls: 0,
        focus() {
            this.focusCalls++;
        }
    });
    const elements = {
        '#contentFrame': contentFrame,
        '.container': { style: {} },
        '#serverInfoForm': { style: {} },
        '#busy': { style: {} },
        '#error': { style: {}, textContent: '' },
        '#baseurl': { value: '' },
        '#auto_connect': { checked: false },
        // navigationInit() probes these; zero-sized means "not visible", which
        // keeps focus handling out of the way of the assertions below.
        '#connect': { offsetWidth: 0, offsetHeight: 0, focus() {} },
        '#abort': { offsetWidth: 0, offsetHeight: 0, focus() {} }
    };
    const storedValues = [];
    const storedState = new Map();
    const storageReads = new Map();
    let deviceInfoCallback;
    let platformBackCalls = 0;
    const testConsole = {
        log() {},
        warn() {},
        error() {}
    };

    const window = addEventTarget({
        console: testConsole,
        localStorage: {
            getItem(name) {
                storageReads.set(name, (storageReads.get(name) || 0) + 1);
                return storedState.get(name) ?? null;
            },
            setItem(name, value) {
                storedState.set(name, value);
                storedValues.push({ name, value });
            },
            removeItem(name) {
                storedState.delete(name);
            }
        }
    });
    const document = {
        onkeydown: null,
        querySelector(selector) {
            return elements[selector] || null;
        },
        getElementById(id) {
            if (id === 'serverlist') {
                return serverList;
            }

            if (elements['#' + id]) return elements['#' + id];
            for (const child of serverList.children) {
                if (child.id === id) {
                    return child;
                }
            }
            return null;
        },
        createElement(tagName) {
            if (tagName !== 'a') {
                return createFakeElement(tagName);
            }

            const anchor = {};
            Object.defineProperty(anchor, 'href', {
                get() {
                    return this.value;
                },
                set(value) {
                    const parsed = new URL(value, 'https://shell.invalid/');
                    this.value = parsed.href;
                    this.protocol = parsed.protocol;
                    this.host = parsed.host;
                }
            });
            return anchor;
        }
    };
    function FakeXMLHttpRequest() {
        xhrRequests.push(this);
    }
    FakeXMLHttpRequest.DONE = 4;
    FakeXMLHttpRequest.prototype.open = function (method, url) {
        this.method = method;
        this.url = url;
    };
    FakeXMLHttpRequest.prototype.send = function () {
        this.sent = true;
    };
    // Mirror the browser, and ajaxRequest.test.js's fake: abort() moves
    // readyState to DONE with status 0 and dispatches readystatechange *before*
    // the abort event. This one used to set a flag and call onabort, so the
    // shell's own XHR paths were exercised against ordering ajax.js exists to
    // survive -- a fidelity fix landing in one fake would not reach the other.
    FakeXMLHttpRequest.prototype.abort = function () {
        this.aborted = true;
        this.readyState = FakeXMLHttpRequest.DONE;
        this.status = 0;
        if (this.onreadystatechange) {
            this.onreadystatechange();
        }
        if (this.onabort) {
            this.onabort({ target: this });
        }
    };
    const context = vm.createContext(window);
    Object.assign(context, {
        document: document,
        console: testConsole,
        webOS: {
            fetchAppInfo(callback) {
                callback({ version: '1.2.3' });
            },
            deviceInfo(callback) {
                deviceInfoCallback = callback;
            },
            platformBack() {
                platformBackCalls++;
            },
            service: {
                request(uri, options) {
                    const request = {
                        options,
                        cancel() { this.cancelled = true; }
                    };
                    if (options.method === 'discover') subscriptions.push(request);
                    return request;
                }
            }
        },
        setTimeout(callback, delay) {
            const timer = { callback: callback, delay: delay };
            timers.push(timer);
            return timer;
        },
        clearTimeout(timer) {
            clearedTimers.push(timer);
        },
        setInterval(callback, delay) {
            const interval = { callback: callback, delay: delay };
            intervals.push(interval);
            return interval;
        },
        clearInterval(interval) {
            clearedIntervals.push(interval);
        },
        XMLHttpRequest: FakeXMLHttpRequest,
        navigator: { userAgent: 'test' },
        btoa(value) {
            return Buffer.from(value).toString('base64');
        }
    });
    window.window = window;
    window.event = null;
    for (const script of scripts) {
        script.runInContext(context);
    }
    if (!realAjax) {
        context.ajax.request = function (url, settings) {
            const request = {
                url, settings,
                aborted: false,
                abort() { this.aborted = true; }
            };
            ajaxRequests.push(request);
            return request;
        };
    }

    return {
        context: context,
        window: window,
        contentWindow: contentWindow,
        contentFrame: contentFrame,
        timers: timers,
        clearedTimers: clearedTimers,
        intervals: intervals,
        clearedIntervals: clearedIntervals,
        xhrRequests: xhrRequests,
        ajaxRequests: ajaxRequests,
        storedValues: storedValues,
        subscriptions,
        announce(server) {
            subscriptions.at(-1).options.onSuccess({ results: { [server.Id]: server } });
        },
        seedStorage(name, value) {
            storedState.set(name, JSON.stringify(value));
        },
        readStorage(name) {
            return JSON.parse(storedState.get(name) ?? 'null');
        },
        storageReads(name) {
            return storageReads.get(name) || 0;
        },
        getServerCard(id) {
            return document.getElementById(id);
        },
        setContentDocument(contentDocument) {
            contentFrame.contentDocument = contentDocument;
        },
        getDeviceInfoCallback() {
            return deviceInfoCallback;
        },
        getPlatformBackCalls() {
            return platformBackCalls;
        }
    };
}

function sendShellMessage(shell, origin, token, type, data) {
    shell.window.dispatchTestEvent('message', {
        source: shell.contentWindow,
        origin: origin,
        data: {
            type: type,
            data: data,
            webOSBridgeToken: token
        }
    });
}

function connectTo(shell, address) {
    shell.context.document.querySelector('#baseurl').value = address;
    shell.context.handleServerSelect();
}

module.exports = {
    SHELL_FILES, loadShell, createContentDocument, extractBridgeToken, sendShellMessage, connectTo
};
