import * as constants from './constants.js';
import {
    audioContext,
    displayMessage,
    feedHTML,
    showHomeUI,
    setScrollingText,
    showNowPlayingUI,
    updateScrollingText
} from './index.js';
import {STATIONS} from "./stations.js";

// Current URL for fetching now-playing info
let currentNowPlayingUrl;
// Timer for scheduling next now-playing fetch
let nowPlayingRequestTimer;
// Currently selected channel index
let selectedChannel;
// Previous track hash to detect changes in now-playing metadata
let previousTrackHash = constants.EMPTY_VAL;
let previousArtworkUrl = constants.EMPTY_VAL;
// Reference to the HTML audio element
let AUDIO_PLAYER;

// Polling intervals for adaptive now-playing requests
// changing constants.NOW_PLAYING_REQUEST_TIMEOUT_MSEC will affect in cascade the following ones since they are multiples
let fastPollingInterval = constants.NOW_PLAYING_REQUEST_TIMEOUT_MSEC;
let pollingInterval = fastPollingInterval * 2;
let slowPollingInterval = fastPollingInterval * 3;
let reallySlowPollingInterval = fastPollingInterval * 4;
let slowPollingDelay = constants.NOW_PLAYING_REQUEST_TIMEOUT_MSEC * 4; // Delay before switching to slower polling (usually the limit of a jingle)
let pollingSwitchTimer;
// Flag indicating if the page is currently visible
let isPageVisible = true;
// Flag to prevent concurrent now-playing fetches
let nowPlayingFetching = false;

// References to channel buttons in the DOM
const channelButtons = [
    document.getElementById(constants.CBS_BUTTON_ID),
    document.getElementById(constants.DF_BUTTON_ID),
    document.getElementById(constants.TDM_BUTTON_ID)
];

// Setup event listeners after DOM content is loaded
window.addEventListener('DOMContentLoaded', function () {
    // Bind each channel button to play the corresponding channel
    channelButtons.forEach((btn, index) => {
        btn.addEventListener(constants.CLICK_EVENT_NAME, () => playChannel(index));
    });

    // Bind stop button to stop playback and reset UI
    document.getElementById(constants.STOP_BUTTON_ID).addEventListener(constants.CLICK_EVENT_NAME, function () {
        stop();
        reset();
    });

    // Initialize audio player reference
    AUDIO_PLAYER = document.getElementById('player');
    if (AUDIO_PLAYER) {
        AUDIO_PLAYER.src = ''; // Start with empty source
        AUDIO_PLAYER.load();
        addAudioEventListeners(AUDIO_PLAYER);
    }

    // Disable text selection on touch devices for channel buttons
    if (isTouchDevice()) {
        channelButtons.forEach(btn => {
            btn.style.userSelect = 'none';
            btn.style.webkitUserSelect = 'none';
            btn.style.msUserSelect = 'none';
            btn.style.MozUserSelect = 'none';
        });
    }

    // Handle visibility change to throttle polling when the tab is hidden
    document.addEventListener("visibilitychange", function () {
        if (document.hidden) {
            pollingInterval = reallySlowPollingInterval;
            isPageVisible = false;
        } else {
            pollingInterval = fastPollingInterval;
            clearTimeout(nowPlayingRequestTimer);
            if (!isPageVisible && currentNowPlayingUrl) {
                isPageVisible = true;
                getNowPlaying();
            }
        }
    });
});

// Stop audio playback and reset the player
export function stop() {
    removeWebConnectorDependencies();
    if (AUDIO_PLAYER) {
        AUDIO_PLAYER.pause();
        AUDIO_PLAYER.src = '';
    }
}

// Detect if the device supports touch
function isTouchDevice() {
    return ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
}

// Disable/Enable all channel buttons to prevent multiple clicks
function setDisabledButtonsState(disabled) {
    channelButtons.forEach(btn => btn.disabled = disabled);
}

// set the playing channel button in red
function setActiveButtonState(channelNumber){
    channelButtons.forEach(btn => btn.classList.remove('active'));
    if(channelNumber > -1){
        channelButtons[channelNumber].classList.add('active');
    }
}

// Play a specific channel by index
export async function playChannel(channelNumber) {

    nowPlayingFetching = false;
    if (audioContext && audioContext.state === 'suspended') {
        audioContext.resume().catch(() => {});
    }
    setDisabledButtonsState(true);
    setActiveButtonState(channelNumber);
    previousTrackHash = constants.EMPTY_VAL;
    previousArtworkUrl = constants.EMPTY_VAL;

    // Show/hide relevant UI elements for now-playing info
    showNowPlayingUI();

    const station = STATIONS[channelNumber];

    try {
        selectedChannel = channelNumber;
        AUDIO_PLAYER.src = station.src;
        AUDIO_PLAYER.load();

        AUDIO_PLAYER.play().catch(function (err) {
            console.warn("Audio play failed:", err);
        });

        // Setup lockscreen media controls
        setLockscreenTrackCommands();

        clearTimeout(nowPlayingRequestTimer);
        previousTrackHash = constants.EMPTY_VAL;
        previousArtworkUrl = constants.EMPTY_VAL;

        displayMessage(constants.LOADING_MSG + station.title + "...");

        // Set now-playing URL for adaptive polling
        currentNowPlayingUrl = constants.NOW_PLAYING_REQUEST_PREFIX + encodeURIComponent(station.title);

        pollingInterval = fastPollingInterval;

        // Switch to slower polling after a delay
        clearTimeout(pollingSwitchTimer);
        pollingSwitchTimer = setTimeout(function () {
            pollingInterval = slowPollingInterval;
        }, slowPollingDelay);

        // Start fetching now-playing metadata
        getNowPlaying();
    } catch (error) {
        console.error("Error playing channel:", error);
        displayMessage("Error while loading " + station.title + ": No audio stream received.");
    } finally {
        setDisabledButtonsState(false);
    }
}

// Add MediaSession event listeners for play/pause actions
function addAudioEventListeners(audioPlayer) {
    if (constants.MEDIASESSION_NAME in navigator) {
        audioPlayer.addEventListener(constants.PLAY_ACTION_NAME, function () {
            navigator.mediaSession.playbackState = 'playing';
        });
        audioPlayer.addEventListener(constants.PAUSE_ACTION_NAME, function () {
            navigator.mediaSession.playbackState = 'paused';
        });
    }
}

// Fetch now-playing metadata from the server
async function getNowPlaying() {
    if (nowPlayingFetching) return;
    nowPlayingFetching = true;

    let trackMetadata;
    try {
        const response = await fetchWithTimeout(currentNowPlayingUrl);
        if (!response.ok) {
            trackMetadata = setDefaultNowPlayingInfo();
        } else {
            trackMetadata = await response.json();
            if (!trackMetadata || typeof trackMetadata.title !== 'string') {
                trackMetadata = setDefaultNowPlayingInfo();
            } else {
                trackMetadata.title = fixEncoding(trackMetadata.title);
                if (!trackMetadata.image_file) {
                    trackMetadata.image_file = constants.DEFAULT_IMAGE_NOT_FOUND;
                }
                addWebConnectorDependencies();
            }
        }
    } catch (error) {
        console.warn("NowPlaying API error:", error);
        trackMetadata = setDefaultNowPlayingInfo();
        pollingInterval = reallySlowPollingInterval;
    } finally {
        nowPlayingFetching = false;
    }

    // Update track metadata if it changed
    const metaDataHash = trackMetadata.title + trackMetadata.image_file;
    const currentArtworkUrl = trackMetadata.image_file;
    const trackChanged = previousTrackHash !== metaDataHash;
    const artworkChanged = previousArtworkUrl !== currentArtworkUrl;

    if (trackChanged) {
        setTrackMetadata(trackMetadata);
        previousTrackHash = metaDataHash;
        feedNowPlaying(trackMetadata);
        pollingInterval = fastPollingInterval;
        if (!artworkChanged) {
            showCoverLoading();
        }
    }
    if (artworkChanged) {
        previousArtworkUrl = currentArtworkUrl;
        updateCover(currentArtworkUrl);
    }
    if (!currentNowPlayingUrl) return;
    nowPlayingRequestTimer = setTimeout(getNowPlaying, pollingInterval);
}

const coverState = {
    currentUrl: null,
    status: 'idle',
};

const failedImages = new Set();

function updateCover(url) {
    if (coverState.currentUrl === url && coverState.status === 'success') {
        return;
    }
    if (failedImages.has(url)) {
        coverState.status = 'error';
        showCover(constants.DEFAULT_IMAGE_NOT_FOUND);
        return;
    }
    coverState.currentUrl = url;
    coverState.status = 'loading';
    showCoverLoading();
    const img = new Image();
    img.onload = () => {
        if (coverState.currentUrl !== url) return;
        coverState.status = 'success';
        showCover(url);
    };

    img.onerror = () => {
        if (coverState.currentUrl !== url) return;
        coverState.status = 'error';
        failedImages.add(url);
        showCover(constants.DEFAULT_IMAGE_NOT_FOUND);
    };
    img.src = url;
}

// Fetch wrapper with timeout using AbortController
async function fetchWithTimeout(url, timeout) {
    timeout = timeout || 4000;
    const controller = new AbortController();
    const id = setTimeout(function () {
        controller.abort();
    }, timeout);

    const response = await fetch(url, {
        signal: controller.signal
    });
    clearTimeout(id);
    return response;
}

// Fix character encoding issues from server
function fixEncoding(str) {
    try {
        return decodeURIComponent(escape(str));
    } catch (e) {
        return str;
    }
}

// Default fallback metadata
function setDefaultNowPlayingInfo() {
    return {
        title: "No info received from Mothership.",
        image_file: constants.DEFAULT_IMAGE_NOT_FOUND
    };
}

// Object storing the current track metadata
const nowPlayingMetadatas = {
    artist: "",
    title: "",
    album: "",
    label: "",
    year: "",
    country: "",
    artwork_url: ""
};

// Parse and set track metadata from server response
function setTrackMetadata(trackMetadata) {
    if (!trackMetadata || typeof trackMetadata.title !== "string") return;

    const trackMetadatas = trackMetadata.title.split(constants.METADATA_SPLIT_CHAR);
    let artist = trackMetadatas[0] || '';
    let title = '';

    const splitString = constants.ARTIST_TITLE_SPLIT_STRING || ' - ';
    if (artist && artist.indexOf(splitString) >= 0) {
        const parts = artist.split(splitString);
        artist = parts[0].trim();
        title = parts[1].trim();
    }

    nowPlayingMetadatas.artist = artist;
    nowPlayingMetadatas.title = title;
    nowPlayingMetadatas.album = trackMetadatas[1] ? trackMetadatas[1].trim() : '';
    nowPlayingMetadatas.label = trackMetadatas[2] ? trackMetadatas[2].trim() : '';
    nowPlayingMetadatas.year = trackMetadatas[3] ? trackMetadatas[3].trim() : '';
    nowPlayingMetadatas.country = trackMetadatas[4] ? trackMetadatas[4].trim() : '';
    nowPlayingMetadatas.artwork_url = trackMetadata.image_file || constants.DEFAULT_IMAGE_NOT_FOUND;

    // Update scrolling text if available
    setScrollingText(trackMetadatas[5] || constants.DEFAULT_SCROLLING_TEXT || '');

    const coverPath = (constants.COVER_PATH_ARRAY && constants.COVER_PATH_ARRAY[selectedChannel]) ? constants.COVER_PATH_ARRAY[selectedChannel] : constants.DEFAULT_IMAGE_NOT_FOUND;
    const artworkSrc =
        nowPlayingMetadatas.artwork_url && nowPlayingMetadatas.artwork_url !== constants.DEFAULT_IMAGE_NOT_FOUND
            ? nowPlayingMetadatas.artwork_url
            : coverPath || constants.DEFAULT_IMAGE_NOT_FOUND;

    // Update MediaSession metadata for lockscreen controls
    if (constants.MEDIASESSION_NAME in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
            title: title,
            artist: artist,
            album: nowPlayingMetadatas.album,
            artwork: [{
                src: artworkSrc
            }]
        });
    }
}

// Setup previous/next track commands for MediaSession
function setLockscreenTrackCommands() {
    if (constants.MEDIASESSION_NAME in navigator) {
        const previousIndex = selectedChannel === 0 ? 2 : (selectedChannel - 1);
        const nextIndex = selectedChannel === 2 ? 0 : (selectedChannel + 1);

        navigator.mediaSession.setActionHandler(constants.PREVIOUS_TRACK_ACTION_NAME, previousIndex !== undefined ? function () {
            playChannel(previousIndex);
        } : null);
        navigator.mediaSession.setActionHandler(constants.NEXT_TRACK_ACTION_NAME, nextIndex !== undefined ? function () {
            playChannel(nextIndex);
        } : null);
    }
}

// Update the HTML UI with current now-playing info
export function feedNowPlaying(nowPlayingMetadata) {
    const meta = nowPlayingMetadata || {};
    const main = nowPlayingMetadatas.artist + constants.ARTIST_TITLE_SPLIT_STRING + nowPlayingMetadatas.title;
    const otherInfo = (nowPlayingMetadatas.album || '') +
        (nowPlayingMetadatas.label ? constants.ARTIST_TITLE_SPLIT_STRING + nowPlayingMetadatas.label : '') +
        (nowPlayingMetadatas.year ? constants.LINE_BREAK + nowPlayingMetadatas.year : '') +
        (nowPlayingMetadatas.country ? ', ' + nowPlayingMetadatas.country : '');

    feedHTML(constants.NOW_PLAYING_DIV_ID, main);
    feedHTML(constants.NOW_PLAYING_DIV_EXT_ID, otherInfo);
    showNowPlayingUI();
}

function showCoverLoading() {
    feedHTML(
        constants.NOW_PLAYING_COVER_DIV_ID,
        '<div class="cover-loading"></div>'
    );
}

function showCover(url){
    feedHTML(constants.NOW_PLAYING_COVER_DIV_ID, getCoverHTMLfromUrl(url || constants.DEFAULT_IMAGE_NOT_FOUND));
}

// Helper to generate cover image element safely
function getCoverHTMLfromUrl(image_url) {
    const img = document.createElement('img');
    img.setAttribute('src', image_url || constants.DEFAULT_IMAGE_NOT_FOUND);
    img.setAttribute('class', 'cover-img');
    img.setAttribute('onerror', `this.src='${constants.DEFAULT_IMAGE_NOT_FOUND}'; this.onerror=null;`);
    return img.outerHTML;
}

// Reset player, UI, and timers
export function reset() {
    feedHTML(constants.NOW_PLAYING_DIV_ID, constants.EMPTY_VAL);
    feedHTML(constants.NOW_PLAYING_DIV_EXT_ID, constants.EMPTY_VAL);
    feedHTML(constants.NOW_PLAYING_COVER_DIV_ID, constants.EMPTY_VAL);
    clearTimeout(nowPlayingRequestTimer);
    clearTimeout(pollingSwitchTimer);
    currentNowPlayingUrl = null;
    previousTrackHash = constants.EMPTY_VAL;
    previousArtworkUrl = constants.EMPTY_VAL;
    selectedChannel = constants.EMPTY_VAL;
    document.title = constants.PAGE_TITLE_DEFAULT;
    showHomeUI();
    displayMessage(constants.SYSTEM_READY_MSG);
    updateScrollingText();
    channelButtons.forEach(btn => {
        btn.classList.remove(constants.IS_DISABLED_CSS_CLASS);
    });
    setActiveButtonState(-1);
}
/* fixes a bug that prevents audio to stop when opening audio files from links outside main view */
document.querySelectorAll('a[target="_blank"]').forEach(link => {
    link.addEventListener('click', () => {
        stopAllAudio();
    });
});

function stopAllAudio() {
    if (!AUDIO_PLAYER) return;
    AUDIO_PLAYER.pause();
    AUDIO_PLAYER.src = '';
    AUDIO_PLAYER.load();
}

/* following two functions adds/remove fake classes to the player to keep the web scrobble connector compatibility
https://github.com/web-scrobbler/web-scrobbler/blob/master/src/connectors/intergalacticfm.ts#L8
*/
function removeWebConnectorDependencies() {
    AUDIO_PLAYER.classList.remove(constants.VJS_PLAY_CONTROL_CLASS);
    AUDIO_PLAYER.classList.remove(constants.VJS_PLAYING_CLASS);
    document.getElementById(constants.MODAL_CONTENT).classList.remove(constants.TRACK_META_CLASS);
}

function addWebConnectorDependencies() {
    AUDIO_PLAYER.classList.add(constants.VJS_PLAY_CONTROL_CLASS);
    AUDIO_PLAYER.classList.add(constants.VJS_PLAYING_CLASS);
    document.getElementById(constants.MODAL_CONTENT).classList.add(constants.TRACK_META_CLASS);
}