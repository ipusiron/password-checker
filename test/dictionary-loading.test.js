import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { read } from './helper.js';
import { checkPasswordStrength, parseDictionary } from '../scoring.js';

// Exercise the actual DOM controller with a deferred fetch, without third-party DOM packages.
function controller() {
    const nodes = new Map();
    const listeners = new Map();
    const scoringCalls = [];
    function node(id) {
        const classes = new Set();
        const children = new Map();
        let text = '';
        return {
            id, value: '', dataset: {}, style: {}, attributes: { type: 'password' },
            handlers: {}, className: '',
            get textContent() { return text; },
            set textContent(value) { text = String(value); },
            classList: {
                add(...names) { names.forEach(name => classes.add(name)); },
                remove(...names) { names.forEach(name => classes.delete(name)); },
                contains(name) { return classes.has(name); }
            },
            addEventListener(name, callback) { this.handlers[name] = callback; },
            getAttribute(name) { return this.attributes[name]; },
            setAttribute(name, value) { this.attributes[name] = String(value); },
            querySelector(selector) {
                if (!children.has(selector)) children.set(selector, node(selector));
                return children.get(selector);
            },
            replaceChildren() { children.clear(); },
            appendChild(child) { children.set(children.size, child); }
        };
    }
    const document = {
        documentElement: {}, title: '',
        getElementById(id) {
            if (!nodes.has(id)) nodes.set(id, node(id));
            return nodes.get(id);
        },
        createElement: node,
        querySelector() { return null; },
        querySelectorAll() { return []; },
        addEventListener(name, callback) {
            if (!listeners.has(name)) listeners.set(name, []);
            listeners.get(name).push(callback);
        },
        dispatchEvent(event) { (listeners.get(event.type) || []).forEach(callback => callback()); }
    };
    let resolveFetch;
    let rejectFetch;
    const request = new Promise((resolve, reject) => { resolveFetch = resolve; rejectFetch = reject; });
    const context = {
        document, window: {}, navigator: { language: 'ja' }, location: { search: '' },
        URLSearchParams, Event,
        fetch(url) { assert.equal(url, 'common-passwords.txt'); return request; },
        parseDictionary,
        checkPasswordStrength(value, dictionary) {
            scoringCalls.push({ value, dictionary });
            return checkPasswordStrength(value, dictionary);
        }
    };
    runInNewContext(read('i18n.js') + '\n' + read('script.js').replace(/^import[^\n]*\n/, '').replace('const I18n = window.I18n;', ''), context);
    document.dispatchEvent(new Event('DOMContentLoaded'));
    return {
        nodes, scoringCalls, resolveFetch, rejectFetch,
        input(value) {
            const input = nodes.get('passwordInput');
            input.value = value;
            input.handlers.input();
        },
        language(value) { context.window.I18n.setLanguage(value); }
    };
}

const settle = () => new Promise(resolve => setImmediate(resolve));
function assertUnevaluated(app, state) {
    assert.equal(app.nodes.get('dictionaryStatus').dataset.state, state);
    assert.equal(app.nodes.get('scoreDisplay').textContent, '—');
    assert.equal(app.nodes.get('strengthMeterFill').style.width, '0%');
    assert.equal(app.scoringCalls.length, 0, 'never score against a missing dictionary');
    for (const id of ['lengthCriteria8', 'lengthCriteria12', 'lengthCriteria16', 'varietyCriteria', 'commonCriteria']) {
        const item = app.nodes.get(id);
        assert.equal(item.classList.contains('valid'), false, id);
        assert.equal(item.querySelector('.criteria-icon').textContent, '—', id);
    }
    assert.equal(app.nodes.get('suggestions').classList.contains('show'), false);
}

test('pending dictionary does not score or mark criteria as achieved across input and language changes', () => {
    const app = controller();
    app.input('password');
    assertUnevaluated(app, 'loading');
    assert.match(app.nodes.get('dictionaryStatus').textContent, /読み込み中/);
    app.language('en');
    assertUnevaluated(app, 'loading');
    assert.match(app.nodes.get('dictionaryStatus').textContent, /Loading/);
    assert.equal(app.nodes.get('commonCriteria').querySelector('.criteria-status').textContent, 'Not evaluated');
    assert.equal(app.nodes.get('passwordInput').value, 'password');
});

for (const failure of ['network', 'http', 'empty', 'body']) {
    test(`dictionary ${failure} failure retains unknown results through language changes`, async () => {
        const app = controller();
        app.input('password');
        if (failure === 'network') app.rejectFetch(new Error('offline'));
        if (failure === 'http') app.resolveFetch({ ok: false });
        if (failure === 'empty') app.resolveFetch({ ok: true, text: async () => ' \r\n ' });
        if (failure === 'body') app.resolveFetch({ ok: true, text: async () => { throw new Error('body failed'); } });
        await settle();
        assertUnevaluated(app, 'error');
        app.language('en');
        assertUnevaluated(app, 'error');
        assert.match(app.nodes.get('dictionaryStatus').textContent, /could not be loaded/);
        app.input('MyDogIsNamedRex2019!');
        assertUnevaluated(app, 'error');
        app.language('ja');
        assertUnevaluated(app, 'error');
    });
}

test('dictionary completion evaluates the current input, not the value at request start', async () => {
    const app = controller();
    app.input('password');
    app.input('MyDogIsNamedRex2019!');
    app.language('en');
    app.resolveFetch({ ok: true, text: async () => read('common-passwords.txt') });
    await settle();
    assert.equal(app.nodes.get('dictionaryStatus').dataset.state, 'ready');
    assert.equal(app.nodes.get('dictionaryStatus').textContent, '');
    assert.equal(app.nodes.get('scoreDisplay').textContent, '90');
    assert.equal(app.scoringCalls.length, 1);
    assert.equal(app.scoringCalls[0].value, 'MyDogIsNamedRex2019!');
    assert.ok(app.scoringCalls[0].dictionary.length > 0);
    app.input('password');
    assert.equal(app.nodes.get('scoreDisplay').textContent, '0');
    assert.equal(app.nodes.get('commonCriteria').classList.contains('valid'), false);
    app.language('ja');
    assert.equal(app.nodes.get('scoreDisplay').textContent, '0');
    assert.equal(app.nodes.get('dictionaryStatus').dataset.state, 'ready');
});

test('dictionary completion releases the pending state even when the input is empty', async () => {
    const app = controller();
    app.resolveFetch({ ok: true, text: async () => read('common-passwords.txt') });
    await settle();
    assert.equal(app.nodes.get('dictionaryStatus').dataset.state, 'ready');
    assert.equal(app.nodes.get('scoreDisplay').textContent, '0');
    assert.equal(app.nodes.get('strengthText').textContent, '');
});
