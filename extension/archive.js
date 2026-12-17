/**
 * Auto-archive, as in Arc: tabs you have not looked at for a set time close by themselves. Each
 * closed tab goes into an archive list in chrome.storage.local first, so you can open it again
 * from the popup or the command bar. The setting is off until you choose a time in the popup.
 */

var ARCHIVE_ALARM = "arclike-auto-archive";
var ARCHIVE_CHECK_MINUTES = 15;
var ARCHIVE_MAX_ENTRIES = 200;
var ARCHIVE_MAX_FAVICON_CHARS = 2048;
// Chrome writes a closed tab to its recently closed list at about the time Arclike archives it.
// A closed tab within this time of an archive entry for the same address is that entry.
var ARCHIVE_SAME_CLOSE_MS = 5 * 60 * 1000;
var ARCHIVE_HOUR_MS = 60 * 60 * 1000;

var archiveAfterHours = 0;   // chrome.storage.local `autoArchiveHours`. 0 means off.
var archivedTabs = [];       // the archive, newest first, as kept in chrome.storage.local
// Reads and writes of the archive run one at a time, so a sweep and a restore cannot overwrite
// each other's change.
var archiveQueue = Promise.resolve();

// Counts and reasons only. The app log is a plain file on disk, so no address or title goes in.
var archiveTrace = function(text) {
	log("Archive::" + text);
	sendToNativeHost({ action: "log", message: "Archive: " + text });
};

var archiveRun = function(step) {
	archiveQueue = archiveQueue.then(step).catch(function(e) {
		archiveTrace("failed: " + e.message);
	});
	return archiveQueue;
};

var archiveRead = async function() {
	var data = await chrome.storage.local.get("archivedTabs");
	return Array.isArray(data && data.archivedTabs) ? data.archivedTabs : [];
};

var archiveWrite = async function(list) {
	archivedTabs = list.slice(0, ARCHIVE_MAX_ENTRIES);
	await chrome.storage.local.set({ archivedTabs: archivedTabs });
};

// Run the check every 15 minutes while the setting is on. An existing alarm is kept, because
// creating it again would restart its period each time the worker starts.
var archiveSchedule = async function() {
	try {
		if (archiveAfterHours > 0) {
			if (!(await chrome.alarms.get(ARCHIVE_ALARM))) {
				await chrome.alarms.create(ARCHIVE_ALARM, { periodInMinutes: ARCHIVE_CHECK_MINUTES });
			}
		} else {
			await chrome.alarms.clear(ARCHIVE_ALARM);
		}
	} catch (e) {
		log("Archive::Could not set the alarm: " + e.message);
	}
};

// Why a tab stays open, or null when it can close. `now` is in ms.
var archiveKeepReason = function(tab, win, now) {
	if (!tab.lastAccessed) {
		return "unknown";
	}
	if (now - tab.lastAccessed < archiveAfterHours * ARCHIVE_HOUR_MS) {
		return "recent";
	}
	if (win.incognito || tab.incognito) {
		return "incognito";
	}
	if (tab.pinned) {
		return "pinned";
	}
	if (tab.active) {
		return "active";
	}
	if (tab.audible) {
		return "audible";
	}
	// Arc never archives pinned tabs. The Arc import puts a space's pinned tabs in a tab group.
	if (tab.groupId !== undefined && tab.groupId !== -1) {
		return "grouped";
	}
	// The other half of a split view is on screen beside the active tab.
	if (tab.splitViewId !== undefined && tab.splitViewId !== -1) {
		return "split";
	}
	if (!tab.url) {
		return "no address";
	}
	return null;
};

var archiveEntry = function(tab, now) {
	var favicon = tab.favIconUrl || "";
	return {
		id: now + "-" + tab.id,
		url: tab.url,
		title: tab.title || "",
		favIconUrl: favicon.length <= ARCHIVE_MAX_FAVICON_CHARS ? favicon : "",
		archivedAt: now
	};
};

// Close every tab that has been idle longer than the setting, after it is in the archive.
var archiveSweep = function(now) {
	return archiveRun(async function() {
		if (!(archiveAfterHours > 0)) {
			return;
		}
		now = now || Date.now();
		var windows = await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] });
		var kept = {};
		var closing = [];
		windows.forEach(function(win) {
			var idle = [];
			(win.tabs || []).forEach(function(tab) {
				var reason = archiveKeepReason(tab, win, now);
				if (reason === null) {
					idle.push(tab);
				} else if (reason !== "recent") {
					kept[reason] = (kept[reason] || 0) + 1;
				}
			});
			// A window always keeps a tab. Its active tab stays, so this is only a safeguard.
			if (idle.length && idle.length >= win.tabs.length) {
				idle.shift();
				kept["last tab"] = (kept["last tab"] || 0) + 1;
			}
			closing = closing.concat(idle);
		});
		if (!closing.length) {
			return;
		}

		var entries = closing.map(function(tab) { return archiveEntry(tab, now); });
		var urls = new Set(entries.map(function(entry) { return entry.url; }));
		var list = (await archiveRead()).filter(function(entry) { return !urls.has(entry.url); });
		await archiveWrite(entries.concat(list));

		var closed = 0;
		try {
			await chrome.tabs.remove(closing.map(function(tab) { return tab.id; }));
			closed = closing.length;
		} catch (e) {
			log("Archive::Could not close the tabs: " + e.message);
		}
		archiveTrace("closed " + closed + " of " + closing.length + " tabs idle over " + archiveAfterHours + " h; kept " +
			(Object.keys(kept).map(function(reason) { return kept[reason] + " " + reason; }).join(", ") || "none") +
			"; archive holds " + archivedTabs.length);
	});
};

// Open an archived tab again and take it out of the archive.
var archiveRestore = function(id) {
	var restored = false;
	return archiveRun(async function() {
		var list = await archiveRead();
		var entry = list.find(function(item) { return item.id === id; });
		if (!entry) {
			return;
		}
		await chrome.tabs.create({ url: entry.url, active: true });
		await archiveWrite(list.filter(function(item) { return item !== entry; }));
		restored = true;
		archiveTrace("restored 1 tab; archive holds " + archivedTabs.length);
	}).then(function() { return restored; });
};

// Take an address out of the archive, once the command bar has opened it.
var archiveForgetUrl = function(url) {
	return archiveRun(async function() {
		var list = await archiveRead();
		var rest = list.filter(function(item) { return item.url !== url; });
		if (rest.length !== list.length) {
			await archiveWrite(rest);
			archiveTrace("reopened " + (list.length - rest.length) + " from the command bar; archive holds " + rest.length);
		}
	});
};

// Whether a recently closed tab from chrome.sessions is a tab this archive closed.
// `lastModified` is in seconds, as chrome.sessions gives it.
var archiveClosedByArchive = function(tab) {
	var closedAt = (tab.lastModified || 0) * 1000;
	return archivedTabs.some(function(entry) {
		return entry.url === tab.url && Math.abs(entry.archivedAt - closedAt) < ARCHIVE_SAME_CLOSE_MS;
	});
};

var archiveSetHours = function(value) {
	var hours = typeof value === "number" && value > 0 ? value : 0;
	if (hours !== archiveAfterHours) {
		archiveTrace(hours ? "on, after " + hours + " h" : "off");
	}
	archiveAfterHours = hours;
	archiveSchedule();
};

chrome.alarms.onAlarm.addListener(function(alarm) {
	if (alarm.name === ARCHIVE_ALARM) {
		archiveSweep();
	}
});

chrome.storage.onChanged.addListener(function(changes, area) {
	if (area !== "local") {
		return;
	}
	if (changes.autoArchiveHours) {
		archiveSetHours(changes.autoArchiveHours.newValue);
	}
	if (changes.archivedTabs) {
		archivedTabs = Array.isArray(changes.archivedTabs.newValue) ? changes.archivedTabs.newValue : [];
	}
});

chrome.storage.local.get(["autoArchiveHours", "archivedTabs"], function(data) {
	archivedTabs = Array.isArray(data && data.archivedTabs) ? data.archivedTabs : [];
	archiveAfterHours = typeof (data && data.autoArchiveHours) === "number" && data.autoArchiveHours > 0 ?
		data.autoArchiveHours : 0;
	archiveSchedule();
});
