# UI inventory (D152)

Every feature, setting and entry point: where it was before the D152 clean-up, where it is now. Paths are taps from the
map. `Anchor` is the testID in the file that proves the row exists; `node tools/ui-inventory.mjs` fails when an anchor
is missing. "same" = not moved. Taps in **bold** went up by one.

Short names: Menu = avatar button in the search row (`/menu`), Layers = map-layers button (`/layers`), Crew = `/crew`,
Friend = friend sheet, S = Settings (Menu → Settings).

## Map (`/`)

| Feature | Before | After | Anchor | File |
|---|---|---|---|---|
| Search | search bar | same | `open-search` | app/index.tsx |
| Snow-removal parking near Montréal (November to April) | new (D158) | Search, empty field or "snow removal" | `near-chip-snow` | ui/NearbyData.tsx |
| BIXI stations near Montréal | new (D158) | Search, empty field or "bixi" | `near-chip-bixi` | ui/NearbyData.tsx |
| Air quality | new (D158) | weather card while navigating | `weather-air` | ui/drive/AirLine.tsx |
| Ghost status | ghost icon in search bar | same, and on the menu switch | `map-ghost` | app/index.tsx |
| Settings | gear | **Menu → Settings** | `open-settings` | app/menu.tsx |
| Crew (unread badge) | side stack | same | `open-crew` | app/index.tsx |
| Stats | side stack | **Menu → Stats** | `open-stats` | app/menu.tsx |
| Drives | side stack | **Menu → Drives** | `open-trips` | app/menu.tsx |
| Places | side stack | **Menu → Places** | `open-places` | app/menu.tsx |
| Explore map on/off | side stack, and S → Customizations | **Layers → Explore map** (one switch, also from S → Map) | `set-explore-map` | app/layers.tsx |
| Recenter | button above the sheet | same | `recenter` | app/index.tsx |
| Crew filter | chip under search (2+ crews) | same | `crew-filter` | ui/home/CrewFilterMenu.tsx |
| Friend cards, sheet, search, filters, sort | bottom | same | `crew-sheet` | ui/home/CrewmateSheet.tsx |
| Friend quick actions, order | long-press card | same | `friend-action-${i.key}` | ui/home/FriendActions.tsx |
| Locate pill | after Locate | same | `locate-pill` | ui/home/LocatePill.tsx |
| Add a place / answer with a pin | long-press map | same | `ask-pin-hint` | app/index.tsx |
| Own avatar | tap own marker; S → Customizations; crew row; stats header | same, and Menu header instead of the settings rows | `menu-avatar` | app/menu.tsx |
| Friend, hazard, place, POI, parked car markers | tap marker | same | `parked-car` | ui/map/ParkedCar.tsx |
| Connection chip | under search, only when off | same | `sync-chip` | ui/shell/SyncChip.tsx |
| Hold for silent SOS | under search | same row, now beside the crew filter | `silent-sos-hold` | ui/safety/SosButton.tsx |
| Routine suggestion, share ETA | toast | same | `routine-suggestion` | app/index.tsx |
| Waze, parking-sign, friends-near notices | toast | same | `moment-toast` | app/index.tsx |
| Map key trouble, pickup banner | banner | same | `mapbox-key-trouble-banner` | app/index.tsx |
| Trip end card, pothole question | card | same | `trip-pothole-ask` | ui/drive/DriveHud.tsx |
| Chat bubbles | left edge | same | `msg-bubble-${b.id}` | ui/chat/MsgBlips.tsx |

## Driving and navigation

| Feature | Before | After | Anchor | File |
|---|---|---|---|---|
| Free drive offer, start, end, add destination | card under search | same, one line instead of two | `free-drive-start` | ui/drive/FreeDriveBar.tsx |
| Drive together (stopped) | button beside search | same | `open-drive-along` | app/index.tsx |
| Speed, limit, curve advice | left | same | `speed-badge` | ui/drive/DrivingHud.tsx |
| Report, six types | right column | same | `report-open` | ui/drive/DrivingHud.tsx |
| Voice: all, alerts, off | right column | same | `voice-toggle` | ui/drive/DrivingHud.tsx |
| Music player | card on the left and note button on the right | stopped: the card alone; moving or no music: note button as before | `music-split` | ui/drive/MusicButton.tsx |
| Music play, next, next playlist | card | same | `music-toggle` | ui/drive/MusicCard.tsx |
| Music drawer: apps, search, playlists, queue, crew queue, match | tap card or note | same | `music-drawer` | ui/drive/MusicDrawer.tsx |
| Walkie, convoy brake / pothole / merge | right column, in a session | same | `convoy-spot-btn` | ui/drive/DrivingHud.tsx |
| Turn banner, lanes, following turn | top | same | `nav-main-banner` | ui/drive/NavBanners.tsx |
| ETA, details, share ETA, end | footer | same | `nav-end` | ui/drive/DriveHud.tsx |
| Live destination, ghost rider chips | footer | same | `ghost-enable-pill` | ui/drive/GhostChip.tsx |
| Faster route, moved destination, best stop | centre | same | `best-stop-btn` | ui/drive/BestStopButton.tsx |
| Co-pilot prompt, bar, sheet | centre, `/copilot` | same | `copilot-bar` | ui/drive/CopilotBar.tsx |
| Still there? | centre | same | `still-there` | ui/drive/DrivingHud.tsx |
| Border, crossing and road warnings | top | same | `road-warn` | ui/drive/RoadWarnBanner.tsx |
| Weather now and ahead | top right | same | `weather-corner` | ui/drive/WeatherCorner.tsx |
| Companions, convoy alerts, follow a drive | top | same | `follow-banner` | ui/drive/FollowBanner.tsx |
| Group invites, asks, meet-ups, regroup | cards | same | `regroup-card` | ui/drive/RegroupCards.tsx |
| Arrival summary, inform crew, add place | sheet | same | `nav-summary` | ui/nav/NavSummarySheet.tsx |

## Menu and layers (new sheets; nothing new in them)

| Feature | Before | After | Anchor | File |
|---|---|---|---|---|
| Ghost mode switch | S → Ghost mode (2 taps) | Menu → Ghost mode (2 taps), and S | `menu-ghost` | app/menu.tsx |
| Memories | Drives → sparkle icon (2) | Menu → Memories (2), and Drives | `menu-memories` | app/menu.tsx |
| Drive together | Crew → Drive-along, Friend | Menu → Drive together, and both | `menu-drive-along` | app/menu.tsx |
| Map look: adaptive, light, dark, custom level and tone | S → Customizations (2) | Layers (1) | `map-theme-` | app/layers.tsx |
| Rain radar | S → Customizations | Layers | `set-rain-radar` | app/layers.tsx |
| Gas, chargers, cameras | S → Customizations | Layers | `set-map-pois` | app/layers.tsx |

## Crew (`/crew`)

| Feature | Before | After | Anchor | File |
|---|---|---|---|---|
| Hold for SOS | header | same (1 tap, then hold) | `sos-hold` | ui/safety/SosButton.tsx |
| Switch crew, All Friends, new crew | chips | same | `crew-new` | app/crew.tsx |
| Crew chat | list row | tile | `open-chat` | app/crew.tsx |
| Drive together | list row | tile | `crew-drive-along` | app/crew.tsx |
| Meet up | list row | tile | `crew-meetup` | app/crew.tsx |
| Music queue | list row | tile | `crew-music` | app/crew.tsx |
| Regroup | list row | same | `crew-regroup` | app/crew.tsx |
| Ping crew and who it reached | above members | same | `crew-ping` | app/crew.tsx |
| Members: presence, battery, owner, inviter | list | same | `member-me` | app/crew.tsx |
| What this crew / all friends see | list row | same row, with the location level | `crew-sees` | app/crew.tsx |
| Add friend (new invite), link, code | button and card | **Invite** screen, its crew chosen | `add-friend-link` | app/invite.tsx |
| Invite to this crew: QR, link | button at the bottom | **Invite** screen | `invite-create` | app/invite.tsx |
| Join code and expiry | bottom | **Invite** screen | `invite-code-create` | app/invite.tsx |
| Active codes, copy, share, expire | bottom | **Invite** screen | `invite-code-expire` | ui/JoinCode.tsx |
| Scan a QR | button | **Invite** screen | `invite-scan` | app/invite.tsx |
| Paste an invite | button | **Invite** screen | `invite-paste` | app/invite.tsx |
| Join with a code | button | **Invite** screen | `join-code-open` | app/invite.tsx |
| Rename (undo) | list row | **Edit crew** | `crew-rename` | app/crew-edit/[id].tsx |
| Remove a member (admin) | button on every member | **Edit crew** | `remove-${m.name}` | app/crew-edit/[id].tsx |
| Who can invite, old devices | Edit crew | same | `inviter-${m.name}` | app/crew-edit/[id].tsx |
| Leave crew | list row | **Edit crew** (everyone has it) | `crew-leave` | app/crew-edit/[id].tsx |
| Remove a friend everywhere | button on every friend in All Friends | **Friend**, last row | `friend-remove` | app/friend/[id].tsx |

## Sharing (`/crew-sharing/[id]`)

| Feature | Before | After | Anchor | File |
|---|---|---|---|---|
| Location level, only during trips | top | same | `tripOnly` | ui/share/ShareFields.tsx |
| Speed, battery, stats, trips, places, emotes, chat, check-in, ride card | switches | same | `${idPrefix}${k}` | ui/share/ShareFields.tsx |
| Which stats | eight switches always open | **behind one row with the count** | `${idPrefix}stats-fields` | ui/share/ShareFields.tsx |
| All Friends: follow crews / override | top | same | `all-friends-mode-` | app/crew-sharing/[id].tsx |
| One person's own settings | list row, opened at the page end | same row, opens under it | `share-user-open-${from + i}` | app/crew-sharing/[id].tsx |
| Share with a friend: summary, custom | Friend | same, six lines are now three | `share-user-mode-` | ui/share/ShareUserRow.tsx |

## Friend (`/friend/[id]`)

| Feature | Before | After | Anchor | File |
|---|---|---|---|---|
| Message, emote, drive together | coloured circles | four main tiles | `friend-emote` | app/friend/[id].tsx |
| Locate | circle | main tile; list row when they are hidden | `friend-locate` | app/friend/[id].tsx |
| Ask location | circle, when hidden | main tile, when hidden | `friend-ask-location` | app/friend/[id].tsx |
| Ask to share once | circle | list row | `friend-ask-once` | app/friend/[id].tsx |
| Meet halfway | circle | list row | `friend-meet-halfway` | app/friend/[id].tsx |
| Share my ETA | circle | list row | `friend-share-eta` | app/friend/[id].tsx |
| Ring | circle | list row | `friend-ring` | app/friend/[id].tsx |
| Live ETA switch, send route, follow | card and buttons | list rows in the same group | `friend-live-eta-toggle` | app/friend/[id].tsx |
| Battery and last update | twice | once | `friend-updated` | ui/friend/FriendInfo.tsx |
| Where, with whom, today's timeline, week | cards | same | `friend-where` | ui/friend/FriendInfo.tsx |
| Stats | card | list row | `friend-stats` | app/friend/[id].tsx |
| Mute notifications | switch | same | `friend-mute` | app/friend/[id].tsx |
| Mute their SOS | switch | same | `friend-sos-mute` | app/friend/[id].tsx |
| Mute their asks | circle | switch beside the other mutes | `friend-ask-mute` | app/friend/[id].tsx |
| Arrives / leaves / once per place, driving home | up to three switches per place | **behind one row with the count** | `friend-arrivals` | app/friend/[id].tsx |

## Settings (`/settings`)

| Setting | Before | After | Anchor | File |
|---|---|---|---|---|
| Background sharing problem | top of Sharing, when wrong | first row of the page, when wrong | `set-bg-fix` | app/settings/index.tsx |
| Ghost mode | S | same | `set-ghost` | app/settings/index.tsx |
| Sharing per crew | S | same | `set-sharing-crew-${c.id}` | app/settings/index.tsx |
| All Friends sharing | S | same | `set-sharing-all-friends` | app/settings/index.tsx |
| SOS | S → SOS | same, first row of its group | `set-sos` | app/settings/index.tsx |
| Voice mode | S | **S → Voice**; the speaker button while driving is unchanged | `voice-mode-` | app/settings/audio.tsx |
| Hazard alerts on/off | S | **S → Driving → Alerts** | `set-hazards` | app/settings/driving.tsx |
| Alert types | S → Driving, folded | same | `set-hazards-checklist` | app/settings/driving.tsx |
| Public reports, report anonymously | S → Driving, folded | S → Driving, open | `set-anon-publish` | app/settings/driving.tsx |
| Dashcam | S, when a model ships | **S → Driving** | `set-dashcam` | app/settings/driving.tsx |
| Dashcam details | S → Dashcam | **S → Driving → Dashcam** | `set-sub-dashcam` | app/settings/driving.tsx |
| Low-battery pings | S | same | `set-battery-heartbeat` | app/settings/index.tsx |
| Home Wi-Fi boost, shared connection nearby | S | **S → Advanced** | `set-group-hub` | app/settings/advanced.tsx |
| Instant wake | S | **S → Advanced** | `set-wake` | app/settings/advanced.tsx |
| Map key | S → Map key | **S → Advanced** | `settings-mapbox-key` | app/settings/advanced.tsx |
| Diagnostics, developer | S | **S → Advanced** | `set-diagnostics` | app/settings/advanced.tsx |
| Tips | S | same | `set-tips` | app/settings/index.tsx |
| Licences, version (7 taps = developer) | S | same | `set-licenses` | app/settings/index.tsx |
| Avatar, ride | S → Customizations | S → Appearance, and Menu header | `set-avatar` | app/settings/appearance.tsx |
| App theme | S → Customizations | S → Appearance | `app-theme-${item.id}` | app/settings/appearance.tsx |
| App language | S → Customizations | S → Appearance | `custom-text-lang-` | app/settings/appearance.tsx |
| Spoken language, English voice, voice pack | S → Customizations | S → Voice | `custom-voice-lang-` | app/settings/audio.tsx |
| Test voice | S → Customizations and S → Audio | S → Voice, once | `voice-test` | app/settings/audio.tsx |
| Installed voices, install voice, native names | S → Audio | S → Voice | `voice-installed` | app/settings/audio.tsx |
| Read chat aloud | S → Audio | S → Voice | `set-read-chat` | app/settings/audio.tsx |
| Map layers | S → Customizations | S → Map → Layers (same sheet as on the map) | `set-map-layers` | app/settings/map.tsx |
| Offline maps | S → Customizations | S → Map | `set-offline` | app/settings/map.tsx |
| Parked car, forget after | S → Customizations | S → Map | `set-parking` | app/settings/map.tsx |
| Fuel grade / electric, fuel use | S → Customizations, only with gas shown | S → Map | `fuel-grade-` | app/settings/map.tsx |
| Ghost rider | S → Customizations | S → Driving | `setting-ghost-rider` | app/settings/driving.tsx |
| Faster route, routines, weather on route | S → Driving | same | `set-auto-faster` | app/settings/driving.tsx |
| Arrivals on lock screen, crew pulse widget | S → Driving | S → Notifications | `setting-arrival-chip` | app/settings/notifications.tsx |
| Overlay, permission, alert bubble, nav ETA (Android) | S → Driving | same | `set-nav-overlay` | app/settings/driving.tsx |
| Music app | S → Driving | same | `set-music-app` | app/settings/driving.tsx |
| Keep route maps, delete saved maps | S → Driving | S → Map → Offline maps | `set-keep-route-maps` | app/settings/offline.tsx |
| Offline area, list, charging only, size limit | S → … → Offline maps | same | `offline-save-area` | app/settings/offline.tsx |
| Emote sound and popups | S → Audio | S → Notifications | `set-emote-sound` | app/settings/notifications.tsx |
| Ring, crew pings, walkie, autoplay | S → Audio | S → Notifications | `set-crew-ping` | app/settings/notifications.tsx |
| Hide previews | S → Audio | S → Notifications | `set-hide-previews` | app/settings/notifications.tsx |
| Nearby moments and distance, quiet hours | S → Audio | S → Notifications | `set-quiet-hours` | app/settings/notifications.tsx |
| Retention, backup, delete account | S → Privacy | same | `set-delete` | app/settings/privacy.tsx |
| Restore backup | key field always open | **row opens the key field** | `set-restore-open` | app/settings/privacy.tsx |
| SOS: silent, crash, check-in, watch, SMS | S → SOS | same | `set-silent-sos` | app/settings/sos.tsx |
| SOS recipients per crew | S → SOS | same | `sos-crew-${c.name}` | app/settings/sos.tsx |
| SOS recipients per person | always open | **row with the count opens them** | `sos-people-${c.name}` | app/settings/sos.tsx |

## Drives, stats, places and the rest

| Feature | Before | After | Anchor | File |
|---|---|---|---|---|
| Drives list, totals, undo delete, GPX | `/trips` | same | `trip-menu-export` | app/trips/index.tsx |
| Drives: period | nine chips in one scrolling row | same row, period and date only | `trips-f-${id}` | app/trips/index.tsx |
| Drives: driver / passenger, score band | same scrolling row | **filter button** | `trips-filter` | app/trips/index.tsx |
| Memories | sparkle icon in Drives | same, and Menu | `trips-memories` | app/trips/index.tsx |
| Trip replay, score, events, passenger, postcard, split | `/trips/[id]` | same | `trip-play` | app/trips/[id].tsx |
| Stats, leaderboard, badges, detail charts | `/stats` | same | `stat-streak` | app/stats/index.tsx |
| Places: add, edit, lists, share for editing | `/places` | same | `place-lists` | app/places/index.tsx |
| Rename a list (its maker) | none | **Places → Lists** | `list-rename` | app/places/lists.tsx |
| Delete a list (its maker; anyone once they left the crew) | none | **Places → Lists** | `list-delete-${l.name}` | app/places/lists.tsx |
| Search: saved, recent, fuel, friends | `/search` | same | `search-input` | app/search.tsx |
| Route: options, origin, swap, hazards, share, other apps, offline | `/route` | same | `route-options` | app/route.tsx |
| Drive together: pick, cars, convoy, regroup | `/drive-along` | same | `da-next` | app/drive-along.tsx |
| Meet up, find spots | `/meetup` | same | `meet-find` | app/meetup.tsx |
| Crew music: host, join, pin, playlists, search | `/music` | same | `mq-app` | app/music.tsx |
| Chat: quick emotes, cards, share route | `/chat/[id]` | same | `chat-send` | app/chat/[id].tsx |
| Emotes: presets, holiday, quips, record, mutes | `/emote/[id]` | same | `emote-record` | app/emote/[id].tsx |
| Memories: photos, title, share, season | `/memories` | same | `mem-share` | app/memories/[id].tsx |
| Postcard | `/postcard` | same | `postcard-share` | app/postcard.tsx |
| Parked car: walk, note, share, forget | `/parked` | same | `parked-note` | app/parked.tsx |
| Hazard: vote, clear, go | `/hazard/[id]` | same | `hazard-yes` | app/hazard/[id].tsx |
| POI: go, prices, camera | `/poi/[id]` | same | `poi-navigate` | app/poi/[id].tsx |
| Onboarding, join, scan | first run | same | `onb-create` | app/onboarding.tsx |
| SOS banner, crash countdown, ring, check-in | over everything | same | `sos-stop` | ui/safety/SosBanner.tsx |
