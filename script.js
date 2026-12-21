/* আলাদা হোস্ট করা JSON ফাইলের URL এখানে বসান */
const PLAYLIST_JSON_URL = "https://gaantv.blogspot.com/.well-known/tv.json";

let player = null;
let playlist = [];
let totalTime = 0;
let currentIdx = -1;
let playerInitialized = false;
let syncTimer = null;
let skipTimer = null;
let stallTimer = null;
let tvMuted = true;
const badVideoIds = new Set();
let skipAttempts = 0;

function showToast(msg) {
    const toast = document.getElementById('toast');
    toast.textContent = msg;
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 2500);
}

function clearPlaybackTimers() {
    if (skipTimer) {
        clearTimeout(skipTimer);
        skipTimer = null;
    }
    if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
    }
}

function loadYouTubeAPI() {
    if (document.getElementById('youtube-iframe-api')) return;
    const tag = document.createElement('script');
    tag.id = 'youtube-iframe-api';
    tag.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(tag);
}

window.onYouTubeIframeAPIReady = function() {
    if (playlist.length > 0) {
        initPlayer();
    }
};

function buildPlaylistFromConfig(cfg) {
    const skipStart = Math.max(0, parseInt(cfg.skipStart, 10) || 0);
    const skipEnd = Math.max(0, parseInt(cfg.skipEnd, 10) || 0);
    const videos = Array.isArray(cfg.videos) ? cfg.videos : [];

    playlist = [];
    totalTime = 0;
    badVideoIds.clear();

    videos.forEach(function(item) {
        if (!item || !item.id) return;
        const id = String(item.id).trim();
        const dur = parseInt(item.duration, 10) || 0;
        if (!id || dur <= 0) return;

        const playableDuration = dur - skipStart - skipEnd;
        if (playableDuration <= 0) return;

        playlist.push({
            id: id,
            start: skipStart,
            duration: playableDuration
        });
        totalTime += playableDuration;
    });
}

async function loadData() {
    const status = document.getElementById('playerStatus');
    try {
        const res = await fetch(PLAYLIST_JSON_URL, { cache: 'no-store' });
        if (!res.ok) throw new Error('JSON fetch failed');
        const cfg = await res.json();
        buildPlaylistFromConfig(cfg);

        if (playlist.length > 0) {
            status.textContent = 'Ready! Click the Play button to start.';
            if (window.YT && window.YT.Player) {
                initPlayer();
            }
        } else {
            status.textContent = 'Not Found Stream';
        }
    } catch (error) {
        buildPlaylistFromConfig({
            skipStart: 5,
            skipEnd: 20,
            videos: [{ id: 'dQw4w9WgXcQ', duration: 212 }]
        });
        status.textContent = 'Server Problem';
        if (window.YT && window.YT.Player) {
            initPlayer();
        }
    }
}

function getNextPlayableIndex(preferredIndex) {
    if (!playlist.length) return -1;
    const start = ((preferredIndex % playlist.length) + playlist.length) % playlist.length;

    for (let offset = 0; offset < playlist.length; offset++) {
        const idx = (start + offset) % playlist.length;
        if (!badVideoIds.has(playlist[idx].id)) {
            return idx;
        }
    }

    // সব ভিডিও ব্লক হয়ে গেলে লিস্ট রিসেট করে আবার চেষ্টা
    badVideoIds.clear();
    return start;
}

function getSync(forceNextIndex) {
    if (!playlist.length || totalTime <= 0) return { index: 0, seek: 5 };

    if (typeof forceNextIndex === 'number') {
        const idx = getNextPlayableIndex(forceNextIndex);
        return { index: idx, seek: playlist[idx].start };
    }

    const now = Math.floor(Date.now() / 1000);
    let elapsed = now % totalTime;
    let cumulative = 0;
    let targetIndex = 0;
    let targetSeek = playlist[0].start;

    for (let i = 0; i < playlist.length; i++) {
        if (elapsed < cumulative + playlist[i].duration) {
            targetIndex = i;
            targetSeek = playlist[i].start + (elapsed - cumulative);
            break;
        }
        cumulative += playlist[i].duration;
    }

    if (badVideoIds.has(playlist[targetIndex].id)) {
        const nextIdx = getNextPlayableIndex(targetIndex + 1);
        return { index: nextIdx, seek: playlist[nextIdx].start };
    }

    return { index: targetIndex, seek: targetSeek };
}

function armStallWatchdog(expectedVideoId, timeoutMs) {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(function() {
        if (!player || typeof player.getPlayerState !== 'function') return;
        const currentItem = playlist[currentIdx];
        if (!currentItem || currentItem.id !== expectedVideoId) return;

        const state = player.getPlayerState();
        // -1: unstarted, 3: buffering, 5: video cued
        if (state !== YT.PlayerState.PLAYING) {
            skipCurrentVideo('প্লে হচ্ছে না / এম্বেড ব্লক — স্কিপ করা হচ্ছে...');
        }
    }, timeoutMs || 8500);
}

function skipCurrentVideo(reasonMsg) {
    if (!playlist.length) return;
    clearPlaybackTimers();

    const failedItem = playlist[currentIdx];
    if (failedItem && failedItem.id) {
        badVideoIds.add(failedItem.id);
    }

    skipAttempts += 1;
    if (skipAttempts > playlist.length * 2) {
        badVideoIds.clear();
        skipAttempts = 0;
    }

    const nextIdx = getNextPlayableIndex((currentIdx >= 0 ? currentIdx : 0) + 1);
    currentIdx = nextIdx;

    if (reasonMsg) {
        document.getElementById('playerStatus').textContent = reasonMsg;
        if (document.getElementById('playOverlay').style.display === 'none') {
            showToast('ভিডিও স্কিপ করা হয়েছে');
        }
    }

    if (player && typeof player.loadVideoById === 'function') {
        const item = playlist[nextIdx];
        player.loadVideoById({
            videoId: item.id,
            startSeconds: Math.max(0, Math.floor(item.start))
        });
        applyAudioState();
        armStallWatchdog(item.id, 8500);
    }
}

function applyAudioState() {
    if (!player) return;
    const slider = document.getElementById('volumeSlider');
    const vol = Number(slider && slider.value) || 80;
    if (tvMuted) {
        if (typeof player.mute === 'function') player.mute();
    } else {
        if (typeof player.setVolume === 'function') player.setVolume(vol);
        if (typeof player.unMute === 'function') player.unMute();
    }
}

function initPlayer() {
    if (playerInitialized || !playlist.length || !window.YT || !window.YT.Player) return;
    playerInitialized = true;

    const s = getSync();
    currentIdx = s.index;

    player = new YT.Player('ytPlayer', {
        width: '100%',
        height: '100%',
        videoId: playlist[s.index].id,
        playerVars: {
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            fs: 0,
            iv_load_policy: 3,
            modestbranding: 1,
            mute: 1,
            rel: 0,
            playsinline: 1,
            enablejsapi: 1,
            start: Math.max(0, Math.floor(s.seek))
        },
        events: {
            onReady: function(event) {
                event.target.mute();
                event.target.playVideo();
                document.getElementById('playerStatus').textContent = 'Ready! Click the Play button to start';
                armStallWatchdog(playlist[currentIdx].id, 9000);
                if (syncTimer) clearInterval(syncTimer);
                syncTimer = setInterval(checkSync, 1500);
            },
            onStateChange: function(event) {
                if (event.data === YT.PlayerState.PLAYING) {
                    skipAttempts = 0;
                    clearPlaybackTimers();
                    // দীর্ঘক্ষণ unstarted/buffering হলে আবার চেক করার জন্য হালকা গার্ড
                    const activeId = playlist[currentIdx] && playlist[currentIdx].id;
                    if (activeId) {
                        stallTimer = setTimeout(function() {
                            if (player && typeof player.getPlayerState === 'function') {
                                const st = player.getPlayerState();
                                if (st === YT.PlayerState.BUFFERING || st === YT.PlayerState.UNSTARTED) {
                                    skipCurrentVideo('বাফারিং সমস্যা — পরের ভিডিওতে যাচ্ছে...');
                                }
                            }
                        }, 15000);
                    }
                } else if (event.data === YT.PlayerState.ENDED) {
                    playNext();
                } else if (event.data === YT.PlayerState.CUED || event.data === YT.PlayerState.UNSTARTED) {
                    const activeId = playlist[currentIdx] && playlist[currentIdx].id;
                    if (activeId) armStallWatchdog(activeId, 7500);
                }
            },
            onError: function(event) {
                // 2, 5, 100, 101, 150 (embed restricted / unavailable / private) -> auto skip
                skipTimer = setTimeout(function() {
                    skipCurrentVideo('এম্বেড প্রোটেকশন বা ত্রুটি — অটো স্কিপ হচ্ছে...');
                }, 400);
            }
        }
    });
}

function checkSync() {
    if (!player || !playlist.length) return;
    const s = getSync();
    if (s.index !== currentIdx && !badVideoIds.has(playlist[currentIdx].id)) {
        playNext();
    }
}

function playNext() {
    if (!player || !playlist.length) return;
    clearPlaybackTimers();
    const s = getSync();
    currentIdx = s.index;
    player.loadVideoById({
        videoId: playlist[s.index].id,
        startSeconds: Math.max(0, Math.floor(s.seek))
    });
    applyAudioState();
    armStallWatchdog(playlist[s.index].id, 8500);
}

function powerOn() {
    const overlay = document.getElementById('playOverlay');
    const slider = document.getElementById('volumeSlider');
    const vol = Number(slider.value) || 80;

    if (player && typeof player.playVideo === 'function') {
        player.setVolume(vol);
        player.unMute();
        player.playVideo();
        tvMuted = false;
        updateVolumeIcon();
        armStallWatchdog(playlist[currentIdx] && playlist[currentIdx].id, 8500);
        overlay.style.opacity = '0';
        setTimeout(() => { overlay.style.display = 'none'; }, 500);
    } else {
        const status = document.getElementById('playerStatus');
        status.textContent = 'চালু করা হচ্ছে...';
        setTimeout(() => {
            if (player && typeof player.playVideo === 'function') {
                player.setVolume(vol);
                player.unMute();
                player.playVideo();
                tvMuted = false;
                updateVolumeIcon();
                overlay.style.opacity = '0';
                setTimeout(() => { overlay.style.display = 'none'; }, 500);
            }
        }, 500);
    }
}

function updateClock() {
    const now = new Date();
    document.getElementById('clock').innerText = now.toLocaleTimeString('en-US', { hour12: true });
    document.getElementById('date').innerText = now.toLocaleDateString('bn-BD', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
    });
}

async function fetchRSS() {
    const newsBar = document.getElementById('newsBar');
    if (!newsBar) return;
    try {
        const feedUrl = 'https://www.prothomalo.com/feed/';
        const apiUrl = 'https://api.rss2json.com/v1/api.json?rss_url=' + encodeURIComponent(feedUrl);
        const res = await fetch(apiUrl);
        const data = await res.json();

        if (data && Array.isArray(data.items) && data.items.length) {
            const titles = data.items.map(item => ' &nbsp;●&nbsp; ' + item.title).join(' &nbsp;&nbsp;&nbsp; ');
            newsBar.innerHTML = 'BANGLA TV সর্বশেষ সংবাদ: ' + titles;
        } else {
            newsBar.textContent = 'BANGLA TV-তে আপনাকে স্বাগতম!';
        }
    } catch (error) {
        newsBar.textContent = 'BANGLA TV • সর্বশেষ সংবাদ ও বিনোদন পেতে আমাদের সঙ্গে থাকুন।';
    }
}

function openModal(type) {
    const content = {
        about: '<h2><i class="fas fa-tv"></i> আমাদের সম্পর্কে</h2>' +
               '<p><strong>BANGLA TV</strong> একটি আধুনিক ২৪/৭ বাংলা ইন্টারনেট টেলিভিশন প্ল্যাটফর্ম।<br>' +
               'সর্বশেষ সংবাদ, বিনোদন ও নিজস্ব সম্প্রচার নিরবচ্ছিন্নভাবে উপভোগ করুন পৃথিবীর যেকোনো প্রান্ত থেকে।</p>' +
               '<div class="info-badge"><i class="fas fa-globe"></i> BanglaTV.web.app</div>',
        contact: '<h2><i class="fas fa-headset"></i> যোগাযোগ ও বিজ্ঞাপন</h2>' +
                 '<p>আপনার প্রতিষ্ঠান বা পণ্যের বিজ্ঞাপন প্রচার এবং যেকোনো তথ্যের জন্য আমাদের সাথে যোগাযোগ করুন:</p>' +
                 '<div class="info-badge"><i class="fas fa-phone-alt"></i> +8801711-466850</div><br>' +
                 '<div class="info-badge"><i class="fas fa-envelope"></i> <a href="mailto:webtocraft@gmail.com">webtocraft@gmail.com</a></div>'
    };
    document.getElementById('modalContent').innerHTML = content[type] || '';
    document.getElementById('modalOverlay').style.display = 'flex';
}
function closeModal() {
    document.getElementById('modalOverlay').style.display = 'none';
}

function toggleRotate() {
    document.body.classList.toggle('rotate-active');
}

async function toggleFS() {
    try {
        if (!document.fullscreenElement) {
            await document.documentElement.requestFullscreen();
        } else {
            await document.exitFullscreen();
        }
    } catch (error) {}
}

async function copyLink() {
    try {
        await navigator.clipboard.writeText(window.location.href);
        showToast('লিংক কপি হয়েছে! এখন শেয়ার করুন।');
    } catch (error) {
        window.prompt('এই লিংকটি কপি করুন:', window.location.href);
    }
}

function updateVolumeIcon() {
    const btn = document.getElementById('volumeBtn');
    if (!btn) return;
    btn.innerHTML = tvMuted ? '<i class="fas fa-volume-mute"></i>' : '<i class="fas fa-volume-up"></i>';
    btn.setAttribute('aria-label', tvMuted ? 'শব্দ চালু করুন' : 'শব্দ বন্ধ করুন');
}

function toggleVolume() {
    if (!player || typeof player.unMute !== 'function') return;
    const slider = document.getElementById('volumeSlider');
    const valueText = document.getElementById('volumeValue');

    if (tvMuted) {
        let volume = Number(slider.value);
        if (volume <= 0) {
            volume = 80;
            slider.value = 80;
        }
        player.setVolume(volume);
        player.unMute();
        tvMuted = false;
        showToast('শব্দ চালু হয়েছে (' + volume + '%)');
    } else {
        player.mute();
        tvMuted = true;
        showToast('শব্দ বন্ধ করা হয়েছে');
    }
    if (valueText) valueText.textContent = slider.value + '%';
    updateVolumeIcon();
}

function changeVolume(value) {
    const volume = Math.max(0, Math.min(100, Number(value)));
    const valueText = document.getElementById('volumeValue');

    if (valueText) valueText.textContent = volume + '%';
    if (!player || typeof player.setVolume !== 'function') return;
    player.setVolume(volume);

    if (volume === 0) {
        player.mute();
        tvMuted = true;
    } else {
        player.unMute();
        tvMuted = false;
    }
    updateVolumeIcon();
}

document.addEventListener('keydown', function(e) {
    if (e.code === 'Space') {
        e.preventDefault();
        if (document.getElementById('playOverlay').style.display !== 'none') {
            powerOn();
        } else {
            toggleVolume();
        }
    } else if (e.key === 'f' || e.key === 'F') {
        toggleFS();
    } else if (e.key === 'Escape') {
        closeModal();
    }
});

document.addEventListener('DOMContentLoaded', function() {
    updateClock();
    fetchRSS();
    loadData();
    loadYouTubeAPI();

    setInterval(updateClock, 1000);
    setInterval(fetchRSS, 180000);
});
