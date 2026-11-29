'use strict';
'require form';
'require fs';
'require uci';
'require dom';
'require rpc';
'require poll';
'require ui';
'require view';
'require validation';
'require tools.widgets as widgets';

const conf = 'dnsproxy';
const instance = 'dnsproxy';
const profileListOptions = ['bootstrap', 'upstream', 'fallback'];
const requiredProfileIds = ['default'];
const upstream_mode = [
	['load_balance', _('Load balance'), _('one upstream per request.')],
	['parallel', _('Parallel'), _('first DNS response wins.')],
	['fastest_addr', _('Fastest address'), _('tests returned IP addresses.')]
];

const callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: ['name'],
	expect: { '': {} }
});

const callHostHints = rpc.declare({
	object: 'luci-rpc',
	method: 'getHostHints',
	expect: { '': {} }
});

const callUciApply = rpc.declare({
	object: 'uci',
	method: 'apply',
	params: [ 'timeout', 'rollback' ],
	expect: { '': {} }
});

const callRestart = rpc.declare({
	object: 'rc',
	method: 'init',
	params: [ 'name', 'action' ],
	expect: { '': {} }
});

function withTimeout(promise, timeout, fallback) {
	return Promise.race([
		Promise.resolve(promise),
		new Promise((resolve) => setTimeout(() => resolve(fallback), timeout))
	]);
}

function getServiceStatus() {
	return L.resolveDefault(callServiceList(conf), {})
		.then((res) => {
			let isrunning = false;
			try {
				isrunning = res[conf]['instances'][instance]['running'];
			} catch (e) { }
			return isrunning;
		});
}

function notify(message, type) {
	ui.addNotification(null, E('p', {}, message), type || 'info');
}

function listValues(value) {
	return L.toArray(value).filter((item) => item != null && item !== '');
}

/* Выключенные записи списка храним рядом: <option>_disabled. Сам сервис читает
 * только <option>, поэтому «снятая галочка» = запись не участвует в работе,
 * но остаётся в списке и включается обратно одним кликом. */
const disabledKey = (option) => option + '_disabled';
const disabledState = {};
const stateKey = (section_id, option) => section_id + '\u0000' + option;

function sameValues(a, b) {
	const left = listValues(a);
	const right = listValues(b);

	return left.length === right.length && left.every((value, index) => value === right[index]);
}

function serverSection() {
	return uci.sections(conf, 'dnsproxy').find((section) => section['.name'] === 'servers') || {};
}

function globalSection() {
	return uci.sections(conf, 'dnsproxy').find((section) => section['.name'] === 'global') || {};
}

function currentProfile() {
	const servers = serverSection();
	const global = globalSection();
	const globalMode = global.upstream_mode || 'load_balance';

	return uci.sections(conf, 'profile').find((profile) => {
		const profileMode = profile.upstream_mode ? profile.upstream_mode.trim() : '';

		if (profileMode && profileMode !== globalMode)
			return false;

		return profileListOptions.every((option) => sameValues(profile[option], servers[option]));
	}) || null;
}

function profileTitle(profile) {
	return profile.label || profile['.name'];
}

function applyProfile(profile_id) {
	if (profile_id && typeof profile_id === 'object' && 'value' in profile_id)
		profile_id = profile_id.value;

	if (!profile_id)
		return notify(_('Select a profile first.'), 'warning');

	const profile = uci.sections(conf, 'profile').find((item) => item['.name'] === profile_id);
	if (!profile)
		return notify(_('The selected DNS profile no longer exists. Reload the page and try again.'), 'error');

	const upstreams = listValues(profile.upstream);
	if (!upstreams.length)
		return notify(_('The selected DNS profile has no upstream servers.'), 'error');

	profileListOptions.forEach((option) => {
		const values = listValues(profile[option]);
		uci.set(conf, 'servers', option, values.length ? values : null);
		/* профиль всегда включает всё, что в нём записано */
		uci.set(conf, 'servers', disabledKey(option), null);
	});

	const mode = profile.upstream_mode ? profile.upstream_mode.trim() : '';
	if (mode)
		uci.set(conf, 'global', 'upstream_mode', mode);

	const map = this ? this.map : null;

	return uci.save()
		.then(() => map ? map.load() : null)
		.then(() => map ? map.reset() : null)
		.then(() => notify(_('DNS profile “%s” has been loaded. Press Save & Apply to activate it.').format(profileTitle(profile)), 'info'))
		.catch((err) => notify(_('Failed to apply DNS profile: %s').format(err.message || err), 'error'));
}

function readList(option) {
	const node = document.getElementById('cbid.%s.%s.%s'.format(conf, 'servers', option));
	const values = [];

	if (!node)
		return values;

	node.querySelectorAll('.item').forEach((item) => {
		const hidden = item.querySelector('input[type="hidden"]');

		if (hidden && hidden.value)
			values.push(hidden.value);
	});

	const input = node.querySelector('.add-item > input.cbi-input-text');
	if (input && input.value.trim() && !input.classList.contains('cbi-input-invalid'))
		values.push(input.value.trim());

	const off = disabledState[stateKey('servers', option)] || new Set();

	return values.filter((value, index) => values.indexOf(value) === index && !off.has(value));
}

function saveCurrentAsProfile() {
	const upstreams = readList('upstream');
	if (!upstreams.length)
		return notify(_('Add at least one upstream server before saving a profile.'), 'warning');

	const profiles = uci.sections(conf, 'profile');
	const section_id = uci.add(conf, 'profile');
	let number = profiles.length + 1;
	const labels = profiles.map((profile) => profile.label);

	while (labels.includes(_('Profile %s').format(number)))
		number++;

	uci.set(conf, section_id, 'label', _('Profile %s').format(number));

	profileListOptions.forEach((option) => {
		const values = readList(option);
		if (values.length)
			uci.set(conf, section_id, option, values);
	});

	const mode = document.getElementById('cbid.%s.%s.%s'.format(conf, 'global', 'upstream_mode'));
	const modeValue = mode ? mode.value.trim() : '';
	if (modeValue)
		uci.set(conf, section_id, 'upstream_mode', modeValue);

	const map = this ? this.map : null;

	return uci.save()
		.then(() => map ? map.load() : null)
		.then(() => map ? map.reset() : null)
		.then(() => notify(_('A new profile has been created. Press Save & Apply to commit it.'), 'info'))
		.catch((err) => notify(_('Failed to save the profile: %s').format(err.message || err), 'error'));
}

function validateUniqueValue(section_id, value) {
	if (!value)
		return _('Expecting: %s').format(_('non-empty value'));

	let duplicate = false;
	uci.sections(this.config, this.section.sectiontype, (res) => {
		if (res['.name'] !== section_id)
			if (res[this.option] === value)
				duplicate = true;
	});
	if (duplicate)
		return _('Expecting: %s').format(_('unique value'));

	return true;
}

function isHost(value) {
	const validator = {
		factory: validation,
		apply(type, val, args) {
			if (val != null)
				this.value = val;

			return validation.types[type].apply(this, args);
		},
		assert(condition) {
			return !!condition;
		}
	};

	return validator.apply('host', value);
}

function stripDomainPrefix(value) {
	const match = value.match(/^\[\/[^\]]*\]\s*(.*)$/);

	return match ? match[1].trim() : value;
}

function validateHostPort(value) {
	if (!value)
		return _('Invalid server address');

	let host = value;
	let port = null;

	if (value.startsWith('[')) {
		const match = value.match(/^\[([0-9a-fA-F:.]+)\](?::(\d+))?$/);

		if (!match)
			return _('Invalid IPv6 address');

		port = match[2];

		if (!isHost(match[1]))
			return _('Invalid IPv6 address');
	}
	else {
		const match = value.match(/^([^:]+)(?::(\d+))?$/);

		if (!match) {
			if (/^[0-9a-fA-F:]+$/.test(value) && value.includes(':'))
				return true;

			return _('Invalid server address');
		}

		host = match[1];
		port = match[2];
	}

	if (port != null && (Number(port) < 1 || Number(port) > 65535))
		return _('Invalid port');

	if (!isHost(host))
		return _('Invalid hostname or IP address');

	return true;
}

function validateSingleServer(value) {
	const server = stripDomainPrefix(value);

	if (!server)
		return _('Invalid server address');

	if (server === '#')
		return true;

	if (server.startsWith('sdns://'))
		return server.length > 7 ? true : _('Invalid DNS stamp');

	const scheme = server.match(/^([a-z0-9+.-]+):\/\/(.*)$/i);
	if (scheme) {
		const name = scheme[1].toLowerCase();
		const rest = scheme[2];

		switch (name) {
		case 'https':
		case 'h3':
			try {
				const url = new URL(server);

				return url.hostname ? true : _('Invalid URL');
			}
			catch (e) {
				return _('Invalid URL');
			}

		case 'udp':
		case 'tcp':
		case 'tls':
		case 'quic':
			return validateHostPort(rest.replace(/\/+$/, ''));

		default:
			return _('Unsupported protocol “%s”').format(name);
		}
	}

	return validateHostPort(server);
}

function validateServerValue(section_id, value) {
	if (!value)
		return true;

	for (const part of value.trim().split(/\s+/)) {
		const result = validateSingleServer(part);

		if (result !== true)
			return result;
	}

	return true;
}

function parseDomainRule(value) {
	const match = value.match(/^\[\/(.*?)\]\s*(.+)$/);

	if (!match)
		return null;

	return {
		domains: match[1].split('/').filter(Boolean),
		server: match[2]
	};
}

function ensureRuleStyles() {
	if (document.getElementById('dnsproxy-rule-styles'))
		return;

	document.head.appendChild(E('style', { 'id': 'dnsproxy-rule-styles' }, [
		'.dnsproxy-rule{display:block;width:100%;min-width:0;white-space:normal;padding-right:1.4em;pointer-events:auto}',
		'.dnsproxy-rule *{pointer-events:auto}',
		'.dnsproxy-rule>summary{display:flex;flex-wrap:wrap;align-items:center;gap:.35em;cursor:pointer;list-style:none;padding:.1em 0}',
		'.dnsproxy-rule>summary::-webkit-details-marker{display:none}',
		'.dnsproxy-rule>summary::before{content:"▸";display:inline-block;width:1em;opacity:.65}',
		'.dnsproxy-rule[open]>summary::before{content:"▾"}',
		'.dnsproxy-rule-count{font-weight:700;white-space:nowrap}',
		'.dnsproxy-rule-server{font-family:monospace;font-size:.95em;padding:0 .3em;border-radius:.25em;background:rgba(127,127,127,.18);max-width:100%;overflow-wrap:anywhere}',
		'.dnsproxy-rule-preview{opacity:.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:34em}',
		'.dnsproxy-rule-actions{display:inline-flex;gap:.25em;margin-left:.25em}',
		'.dnsproxy-rule-actions .cbi-button{padding:.05em .45em;font-size:.85em}',
		'.dnsproxy-domains{display:flex;flex-wrap:wrap;gap:.25em;max-height:11em;overflow:auto;margin:.35em 0 .1em 1.3em;padding:.25em;border-left:2px solid rgba(127,127,127,.35)}',
		'.dnsproxy-domain{font-size:.85em;white-space:nowrap;padding:.05em .35em;border-radius:.25em;background:rgba(127,127,127,.15)}',
		'.dnsproxy-enable{flex:0 0 auto;margin:0 .45em 0 0;cursor:pointer;vertical-align:middle}',
		'.cbi-dynlist .item.dnsproxy-off{opacity:.55}',
		'.cbi-dynlist .item.dnsproxy-off > span{text-decoration:line-through}'
	].join('\n')));
}

function decorateRuleItem(item) {
	if (item.dataset.dnsproxyRule === '1')
		return;

	const hidden = item.querySelector('input[type="hidden"]');
	const label = item.querySelector('span');

	if (!hidden || !label)
		return;

	const rule = parseDomainRule(hidden.value);

	if (!rule || (rule.domains.length < 2 && hidden.value.length < 100))
		return;

	item.dataset.dnsproxyRule = '1';
	label.style.display = 'block';
	label.style.width = '100%';

	const count = rule.domains.length;
	const preview = rule.domains.slice(0, 3).join(', ') + (count > 3 ? ', …' : '');
	const summary = E('summary', {}, [
		E('span', { 'class': 'dnsproxy-rule-count' },
			count === 1 ? _('1 domain') : _('%s domains').format(count)),
		E('span', {}, ' → '),
		E('code', { 'class': 'dnsproxy-rule-server' }, rule.server || _('common servers')),
		E('span', { 'class': 'dnsproxy-rule-preview' }, preview),
		E('span', { 'class': 'dnsproxy-rule-actions' }, [
			E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-edit dnsproxy-edit',
				'title': _('Edit this rule'),
				'click': (ev) => ev.preventDefault()
			}, [ _('Edit') ])
		])
	]);
	const domains = E('div', { 'class': 'dnsproxy-domains' });
	const details = E('details', { 'class': 'dnsproxy-rule' }, [ summary, domains ]);

	details.addEventListener('toggle', () => {
		if (!details.open || domains.firstChild)
			return;

		rule.domains.forEach((domain) => {
			domains.appendChild(E('span', { 'class': 'dnsproxy-domain' }, domain));
		});

		if (!rule.domains.length)
			domains.appendChild(E('em', {}, _('unqualified names only')));
	});

	while (label.firstChild)
		label.removeChild(label.firstChild);

	label.appendChild(details);
}

function decorateRuleItems(node) {
	node.querySelectorAll('.item').forEach(decorateRuleItem);
}

function editRuleModal(item, node) {
	const hidden = item.querySelector('input[type="hidden"]');
	const textarea = E('textarea', {
		'class': 'cbi-input-textarea',
		'rows': 12,
		'style': 'width:100%;font-family:monospace'
	}, [ hidden ? hidden.value : '' ]);

	const save = () => {
		const value = textarea.value.trim();

		if (!value) {
			ui.addNotification(null, E('p', {}, _('The rule cannot be empty.')), 'warning');
			return;
		}

		const error = validateServerValue('servers', value);

		if (error !== true) {
			ui.addNotification(null, E('p', {}, error), 'error');
			return;
		}

		if (hidden)
			hidden.value = value;

		const label = item.querySelector('span');
		if (label) {
			while (label.firstChild)
				label.removeChild(label.firstChild);

			label.appendChild(document.createTextNode(value));
		}

		delete item.dataset.dnsproxyRule;
		decorateRuleItem(item);

		node.dispatchEvent(new CustomEvent('cbi-dynlist-change', {
			bubbles: true,
			detail: { element: node, value: value, add: false }
		}));

		ui.hideModal();
	};

	ui.showModal(_('Edit upstream rule'), [
		E('p', {}, _('Format: %s').format('[/domain1/domain2/…/]server')),
		textarea,
		E('div', { 'class': 'right' }, [
			E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, [ _('Cancel') ]),
			E('button', { 'class': 'cbi-button cbi-button-positive important', 'click': save }, [ _('Save') ])
		])
	]);
}

/*
 * DynamicList that lets the user click an existing entry to edit it.
 * Clicking an entry moves its value into the input field, where it can be
 * changed and added back. The × area on the right still deletes the entry.
 * Long domain lists are collapsed into a compact summary that can be expanded.
 */
const EditableList = form.DynamicList.extend({
	__name__: 'CBI.EditableList',

	load(section_id) {
		const on = listValues(this.super('load', section_id));
		const cfg = this.uciconfig ?? this.section.uciconfig ?? this.map.config;
		const sec = this.ucisection ?? section_id;
		const off = listValues(this.map.data.get(cfg, sec, disabledKey(this.option)));

		disabledState[stateKey(section_id, this.option)] = new Set(off);

		return on.concat(off);
	},

	write(section_id, formvalue) {
		const values = (this.formvalue(section_id) || [])
			.filter((value) => value != null && value !== '');
		const off = disabledState[stateKey(section_id, this.option)] || new Set();

		const on = values.filter((value) => !off.has(value));
		const disabled = values.filter((value) => off.has(value));

		uci.set(this.config, section_id, this.option, on.length ? on : null);
		uci.set(this.config, section_id, disabledKey(this.option), disabled.length ? disabled : null);
	},

	renderWidget(section_id, option_index, cfgvalue) {
		const self = this;
		const node = this.super('renderWidget', [section_id, option_index, cfgvalue]);
		const input = node.querySelector('.add-item > input.cbi-input-text');

		if (!input)
			return node;

		ensureRuleStyles();
		decorateRuleItems(node);

		const off = disabledState[stateKey(section_id, this.option)] || new Set();

		const decorateToggles = () => {
			node.querySelectorAll('.item').forEach((item) => {
				if (item.dataset.dnsproxyToggle === '1')
					return;

				const hidden = item.querySelector('input[type="hidden"]');
				if (!hidden)
					return;

				item.dataset.dnsproxyToggle = '1';

				const box = E('input', {
					'type': 'checkbox',
					'class': 'dnsproxy-enable',
					'title': _('Disable this entry without deleting it')
				});

				box.checked = !off.has(hidden.value);
				item.classList.toggle('dnsproxy-off', !box.checked);

				box.addEventListener('mousedown', (ev) => ev.stopPropagation());
				box.addEventListener('click', (ev) => ev.stopPropagation());
				box.addEventListener('change', () => {
					if (box.checked)
						off.delete(hidden.value);
					else
						off.add(hidden.value);

					item.classList.toggle('dnsproxy-off', !box.checked);

					/* сразу раскладываем записи по двум спискам: активные — в
					 * upstream, выключенные — в upstream_disabled */
					const values = Array.prototype.map.call(
						node.querySelectorAll('.item input[type="hidden"]'),
						(input) => input.value).filter(Boolean);
					const on = values.filter((value) => !off.has(value));
					const disabled = values.filter((value) => off.has(value));

					uci.set(conf, section_id, self.option, on.length ? on : null);
					uci.set(conf, section_id, disabledKey(self.option), disabled.length ? disabled : null);

					/* применяем сразу (без rollback-таймера), чтобы не зависеть
					 * от кнопки «Сохранить и применить» */
					window.clearTimeout(node.__dnsproxyApplyTimer);
					node.__dnsproxyApplyTimer = window.setTimeout(() => {
						uci.save()
							.then(() => callUciApply(10, false))
							.then(() => callRestart('dnsproxy', 'restart'))
							.then(() => notify(box.checked
								? _('Entry enabled and applied.')
								: _('Entry disabled and applied.'), 'info'))
							.catch((e) => notify(_('Failed to apply the change: %s').format(e.message || e), 'error'));
					}, 700);
				});

				item.insertBefore(box, item.firstChild);
			});
		};

		decorateToggles();

		if (window.MutationObserver)
			new MutationObserver(() => {
				decorateRuleItems(node);
				decorateToggles();
			}).observe(node, { childList: true });

		node.addEventListener('click', (ev) => {
			if (ev.target.closest('.dnsproxy-enable'))
				return;
			const item = ev.target.closest('.item');

			if (!item || !node.contains(item))
				return;

			const editButton = ev.target.closest('.dnsproxy-edit');
			if (item.querySelector('.dnsproxy-rule')) {
				if (editButton) {
					ev.preventDefault();
					editRuleModal(item, node);
				}

				return;
			}

			if (ev.target.closest('.cbi-button'))
				return;

			const rect = item.getBoundingClientRect();
			const afterStyles = window.getComputedStyle(item, '::after');
			const afterWidth = parseFloat(afterStyles.width) || 0;

			if (rect.right - ev.clientX <= afterWidth)
				return;

			const hidden = item.querySelector('input[type="hidden"]');
			if (!hidden)
				return;

			const pending = input.value.trim();
			if (pending && !input.classList.contains('cbi-input-invalid')) {
				const before = node.querySelectorAll('.item').length;

				dom.callClassMethod(node, 'addItem', node, pending, null, false);

				if (node.querySelectorAll('.item').length > before) {
					const added = node.querySelector('.add-item').previousElementSibling;

					if (added)
						node.insertBefore(added, item);
				}
			}

			item.parentNode.removeChild(item);
			input.value = hidden.value;
			input.focus();

			node.dispatchEvent(new CustomEvent('cbi-dynlist-change', {
				bubbles: true,
				detail: { element: node, value: hidden.value, add: false }
			}));
		});

		return node;
	}
});

return view.extend({

	load() {
	// Some footstrap builds hang on batched ubus requests; force one call per request.
	if (!rpc.__dnsproxyNoBatch) {
		const originalCall = rpc.call;

		rpc.call = function(request, callback) {
			return originalCall.call(this, request, callback, true);
		};
		rpc.__dnsproxyNoBatch = true;
	}

	return withTimeout(uci.load('dnsproxy'), 8000, null)
		.then(() => [false, {}]);
	},

	poll_status(nodes, stat) {
		const isRunning = stat[0];
		let view = nodes.querySelector('#service_status');

		if (isRunning) {
			view.innerHTML = "<span style=\"color:green;font-weight:bold\">" + instance + " - " + _("SERVER RUNNING") + "</span>";
		} else {
			view.innerHTML = "<span style=\"color:red;font-weight:bold\">" + instance + " - " + _("SERVER NOT RUNNING") + "</span>";
		}
		return;
	},

	render(res) {
		const isRunning = res[0];
		const hosts = res[1];

		let m, s, o, ss, so;

		m = new form.Map('dnsproxy', _('DNS Proxy'));

		s = m.section(form.NamedSection, '_status');
		s.render = function (section_id) {
			return E('div', { class: 'cbi-section' }, [
				E('div', { id: 'service_status' }, _('Collecting data ...'))
			]);
		};

		s = m.section(form.NamedSection, 'global', 'dnsproxy');

		s.tab('main', _('Main'));

		o = s.taboption('main', form.Flag, 'enabled', _('Enable'));
		o.default = o.disabled;

		o = s.taboption('main', form.Flag, 'verbose', _('Verbose'));

		o = s.taboption('main', form.Value, 'log_file', _('Log file path'));
		o.datatype = 'file';

		o = s.taboption('main', form.DynamicList, 'listen_addr', _('Listen address'));
		o.datatype = "list(ipaddr(1))";
		o.value('127.0.0.1');
		o.value('::1');

		let ipaddrs = {}, ip6addrs = {};
		for (let mac in hosts) {
			let addrs = L.toArray(hosts[mac].ipaddrs || hosts[mac].ipv4);
			let addrs6 = L.toArray(hosts[mac].ip6addrs || hosts[mac].ipv6);

			for (let i = 0; i < addrs.length; i++)
				ipaddrs[addrs[i]] = hosts[mac].name || mac;
			for (let i = 0; i < addrs6.length; i++)
				ip6addrs[addrs6[i]] = hosts[mac].name || mac;
		};
		L.sortedKeys(ipaddrs, null, 'addr').forEach((ipv4) => {
			o.value(ipv4, ipaddrs[ipv4] ? '%s (%s)'.format(ipv4, ipaddrs[ipv4]) : ipv4);
		});
		L.sortedKeys(ip6addrs, null, 'addr').forEach((ipv6) => {
			o.value(ipv6, ip6addrs[ipv6] ? '%s (%s)'.format(ipv6, ip6addrs[ipv6]) : ipv6);
		});

		o = s.taboption('main', form.DynamicList, 'listen_port', _('Listen ports'));
		o.datatype = "list(and(port, min(1)))";
		o.default = '5353';
		o.rmempty = false;

		o = s.taboption('main', form.Flag, 'ipv6_disabled', _('Disable IPv6'));

		o = s.taboption('main', form.Flag, 'refuse_any', _('Refuse <code>ANY</code> requests'));

		o = s.taboption('main', form.Flag, 'insecure', _('Disable secure TLS cert validation'));

		o = s.taboption('main', form.Flag, 'http3', _('Enable HTTP/3 for DoH'));
		o.description = _('Use HTTP/3 when it is faster. HTTPS fallback remains available.');

		o = s.taboption('main', form.Value, 'timeout', _('Timeout for queries to remote upstream (default: 10s)'));
		o.datatype = 'string';

		o = s.taboption('main', form.Value, 'rate_limit', _('Ratelimit (requests per second)'));
		o.datatype = "and(uinteger, min(1))";

		o = s.taboption('main', form.Value, 'udp_buf_size', _('Size of the UDP buffer in bytes. Set 0 use the system default'));
		o.datatype = 'uinteger';

		o = s.taboption('main', form.RichListValue, 'upstream_mode', _('Upstream selection mode'),
			_('For the lowest DNS response time choose Parallel.') + '</br>' +
			_('Fastest address performs additional IP reachability tests and is a different, slower operation.'));
		upstream_mode.forEach((res) => {
			o.value.apply(o, res);
		})
		o.rmempty = false;

		s.tab('cache', _('Cache'));

		o = s.taboption('cache', form.SectionValue, '_cache', form.NamedSection, 'cache', 'dnsproxy');
		ss = o.subsection;

		so = ss.option(form.Flag, 'enabled', _('Enable Cache'));

		so = ss.option(form.Flag, 'cache_optimistic', _('Optimistic Cache'));
		so.retain = true;
		so.depends('enabled', '1');

		so = ss.option(form.Value, 'size', _('Cache size (in bytes)'));
		so.datatype = "and(uinteger, min(512))";
		so.default = '65535';
		so.retain = true;
		so.depends('enabled', '1');

		so = ss.option(form.Value, 'min_ttl', _('Min TTL value for DNS entries, in seconds'));
		so.datatype = "and(uinteger, range(1,3600))";
		so.retain = true;
		so.depends('enabled', '1');

		so = ss.option(form.Value, 'max_ttl', _('Max TTL value for DNS entries, in seconds'));
		so.datatype = "and(uinteger, min(60))";
		so.retain = true;
		so.depends('enabled', '1');

		s.tab('dns64', _('DNS64'));

		o = s.taboption('dns64', form.SectionValue, '_dns64', form.NamedSection, 'dns64', 'dnsproxy');
		ss = o.subsection;

		so = ss.option(form.Flag, 'enabled', _('Enable DNS64'));

		so = ss.option(form.Value, 'dns64_prefix', _('DNS64 Prefix'));
		so.datatype = "ip6addr(1)";
		so.default = '64:ff9b::';
		so.retain = true;
		so.depends('enabled', '1');

		s.tab('edns', _('EDNS'));

		o = s.taboption('edns', form.SectionValue, '_edns', form.NamedSection, 'edns', 'dnsproxy');
		ss = o.subsection;

		so = ss.option(form.Flag, 'enabled', _('Enable EDNS'));

		so = ss.option(form.Value, 'edns_addr', _('EDNS Client Address'));
		so.datatype = "ipaddr(1)";
		so.retain = true;
		so.depends('enabled', '1');

		s.tab('bogus_nxdomain', _('Bogus-NXDOMAIN'));

		o = s.taboption('bogus_nxdomain', form.SectionValue, '_bogus_nxdomain', form.NamedSection, 'bogus_nxdomain', 'dnsproxy');
		ss = o.subsection;

		so = ss.option(form.DynamicList, 'ip_addr', _('Convert matching single IP responses to NXDOMAIN'));
		so.datatype = "list(ipaddr)";

		s.tab('servers', _('Upstreams'));

		o = s.taboption('servers', form.SectionValue, '_servers', form.NamedSection, 'servers', 'dnsproxy');
		ss = o.subsection;

		so = ss.option(EditableList, 'upstream', _('Upstream DNS Server'),
			_('One server per entry. Examples: %s.').format('1.1.1.1, tls://dns.adguard-dns.com, https://dns.google/dns-query, quic://dns.adguard-dns.com, sdns://…') + '<br>' +
			_('A domain-specific upstream looks like %s.').format('[/lan/]192.168.1.1:53') + '<br>' +
			_('Uncheck an entry to disable it without deleting. Click an entry to edit it. Drag to reorder, use × to delete.'));
		so.placeholder = 'https://dns.example/dns-query';
		so.rmempty = false;
		so.validate = validateServerValue;

		so = ss.option(EditableList, 'bootstrap', _('Bootstrap DNS Server'),
			_('Plain DNS servers used to resolve the hostnames of DoH/DoT/DoQ upstreams.') + '<br>' +
			_('Example: %s.').format('1.1.1.1:53'));
		so.placeholder = '1.1.1.1:53';
		so.validate = validateServerValue;

		so = ss.option(EditableList, 'fallback', _('Fallback DNS Server'),
			_('Used only when all upstream servers fail.') + '<br>' +
			_('Example: %s.').format('8.8.8.8:53'));
		so.placeholder = '8.8.8.8:53';
		so.validate = validateServerValue;

		o = s.taboption('servers', form.DummyValue, '_profile_switcher', _('DNS profiles'),
			_('Profiles are optional shortcuts. The lists above are the actual configuration; ' +
			  'a profile is applied only when you press Apply.'));
		o.renderWidget = function () {
			const profiles = uci.sections(conf, 'profile');
			const active = currentProfile();

			const select = E('select', {
				'id': 'dnsproxy-profile-select',
				'class': 'cbi-input-select',
				'disabled': profiles.length ? null : ''
			}, profiles.map((profile) => E('option', {
				'value': profile['.name'],
				'selected': (active && active['.name'] === profile['.name']) ? '' : null
			}, profileTitle(profile))));

			const current = active
				? _('Current: %s').format(profileTitle(active))
				: _('Current: custom configuration');

			return E('div', {}, [
				E('div', { 'style': 'display:flex;gap:.75em;align-items:center;flex-wrap:wrap' }, [
					select,
					E('button', {
						'class': 'cbi-button cbi-button-positive important',
						'disabled': profiles.length ? null : '',
						'click': ui.createHandlerFn(this, applyProfile, select)
					}, _('Use selected profile')),
					E('button', {
						'class': 'cbi-button cbi-button-action',
						'click': ui.createHandlerFn(this, saveCurrentAsProfile)
					}, _('Save current as profile'))
				]),
				E('p', { 'style': 'margin:.5em 0 0' }, current),
				profiles.length ? '' : E('p', {}, _('You can also edit the lists above without using profiles.'))
			]);
		};

		o = s.taboption('servers', form.SectionValue, '_profiles', form.GridSection, 'profile', _('DNS profile templates'),
			_('Edit a profile in the modal, then press Apply in its row. The Active badge marks the profile matching the saved configuration.'));
		ss = o.subsection;
		ss.anonymous = true;
		ss.addremove = true;
		ss.rowcolors = true;
		ss.sortable = true;
		ss.nodescriptions = true;
		ss.addbtntitle = _('Add DNS profile');
		ss.handleRemove = function(section_id, ev) {
			if (requiredProfileIds.includes(section_id)) {
				notify(_('This preset profile cannot be deleted. Rename or edit it instead.'), 'warning');
				return;
			}

			return form.GridSection.prototype.handleRemove.apply(this, arguments);
		};
		ss.renderRowActions = function(section_id, more_label, trEl) {
			const td = form.GridSection.prototype.renderRowActions.apply(this, arguments);
			const actions = td ? td.lastElementChild : null;
			const active = currentProfile();

			if (!actions)
				return td;

			if (active && active['.name'] === section_id) {
				actions.insertBefore(E('span', {
					'class': 'cbi-button cbi-button-positive',
					'style': 'pointer-events:none;opacity:.85'
				}, [ _('Active') ]), actions.firstChild);
			}
			else {
				actions.insertBefore(E('button', {
					'class': 'cbi-button cbi-button-apply',
					'click': ui.createHandlerFn(this, applyProfile, section_id)
				}, [ _('Apply') ]), actions.firstChild);
			}

			return td;
		};

		so = ss.option(form.Value, 'label', _('Profile name'));
		so.rmempty = false;
		so.validate = validateUniqueValue;

		so = ss.option(form.RichListValue, 'upstream_mode', _('Upstream selection mode'));
		so.value(' ', _('Keep current mode'));
		upstream_mode.forEach((res) => {
			so.value.apply(so, res);
		})
		so.load = function(section_id) {
			let value = this.super('load', section_id);
			if (!value)
				return ' ';

			return value;
		}
		so.write = function(section_id, value) {
			if (!value.trim())
				return this.super('remove', section_id);

			return form.RichListValue.prototype.write.call(this, section_id, value);
		}
		so.textvalue = function(section_id) {
			let cval = this.cfgvalue(section_id);
			let i = this.keylist.indexOf(cval);

			if (i < 0)
				return cval;

			let val = this.vallist[i];

			return dom.elem(val) ? val.firstChild.textContent : (val != null ? val : cval);
		}

		so = ss.option(EditableList, 'bootstrap', _('Bootstrap DNS'));
		so.validate = validateServerValue;
		so.modalonly = true;

		so = ss.option(EditableList, 'upstream', _('Upstream DNS'),
			_('Allows the use of a specified upstream for specific domain. <a href="%s" target="_blank">Syntax reference</a>.')
			.format('https://github.com/AdguardTeam/dnsproxy#specifying-upstreams-for-domains'));
		so.rmempty = false;
		so.validate = validateServerValue;
		so.modalonly = true;

		so = ss.option(EditableList, 'fallback', _('Fallback DNS'));
		so.validate = validateServerValue;
		so.modalonly = true;

		return m.render()
		.then(L.bind(function(m, nodes) {
			poll.add(L.bind(function() {
				return Promise.all([
					withTimeout(getServiceStatus(), 5000, false)
				]).then(L.bind(this.poll_status, this, nodes));
			}, this), 3);
			return nodes;
		}, this, m));
	}
});
