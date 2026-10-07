import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { LocalNotificationSchema } from '@capacitor/local-notifications';

const PROGRESS_STORAGE_KEY = 'quizReminders.dailyProgress';
const SETTINGS_STORAGE_KEY = 'quizReminders.settings';
const LAST_SYNC_STORAGE_KEY = 'quizReminders.lastSync';
const CHANNEL_ID = 'quiz-reminders';
const DAYS_TO_SCHEDULE = 90;
const FOLLOW_UP_DELAY_MS = 2 * 60 * 60 * 1000;

export interface QuizReminderSettings {
    enabled: boolean;
    firstReminderTime: string;
    askForAnother: boolean;
}

const DEFAULT_REMINDER_SETTINGS: QuizReminderSettings = {
    enabled: true,
    firstReminderTime: '18:00',
    askForAnother: true,
};

interface DailyQuizProgress {
    dateKey: string;
    completedQuizzes: number;
    followUpScheduled: boolean;
    followUpAt: string | null;
}

interface QuizReminderExtra {
    quizReminder: true;
    kind: 'daily' | 'follow-up';
    dateKey: string;
    targetPath: '/category';
}

function isNative(): boolean {
    return Capacitor.isNativePlatform();
}

function dateKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function notificationId(date: Date, slot: number): number {
    const compactDate = dateKey(date).replaceAll('-', '');
    return Number(`${compactDate}${slot}`);
}

function startOfDay(date: Date): Date {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, days: number): Date {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
}

function loadStoredProgress(): DailyQuizProgress | null {
    try {
        const stored = JSON.parse(localStorage.getItem(PROGRESS_STORAGE_KEY) ?? 'null') as Partial<DailyQuizProgress> | null;
        if (typeof stored?.dateKey === 'string') {
            return {
                dateKey: stored.dateKey,
                completedQuizzes: Math.max(0, Number(stored.completedQuizzes) || 0),
                followUpScheduled: stored.followUpScheduled === true,
                followUpAt: typeof stored.followUpAt === 'string' ? stored.followUpAt : null,
            };
        }
    } catch (error) {
        console.warn('Could not read quiz reminder progress:', error);
    }

    return null;
}

function loadProgress(now = new Date()): DailyQuizProgress {
    const today = dateKey(now);
    const stored = loadStoredProgress();
    if (stored?.dateKey === today) return stored;

    return {
        dateKey: today,
        completedQuizzes: 0,
        followUpScheduled: false,
        followUpAt: null,
    };
}

function saveProgress(progress: DailyQuizProgress): void {
    try {
        localStorage.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(progress));
    } catch (error) {
        console.warn('Could not save quiz reminder progress:', error);
    }
}

function getReminderSyncSignature(now = new Date()): string {
    const progress = loadProgress(now);
    return JSON.stringify({
        date: dateKey(now),
        settings: getQuizReminderSettings(),
        completedToday: progress.completedQuizzes > 0,
        followUpScheduled: progress.followUpScheduled,
        followUpAt: progress.followUpAt,
    });
}

function isReminderSyncCurrent(): boolean {
    return localStorage.getItem(LAST_SYNC_STORAGE_KEY) === getReminderSyncSignature();
}

function markReminderSyncCurrent(): void {
    localStorage.setItem(LAST_SYNC_STORAGE_KEY, getReminderSyncSignature());
}

export function getQuizReminderSettings(): QuizReminderSettings {
    try {
        const stored = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? 'null') as Partial<QuizReminderSettings> | null;
        return { ...DEFAULT_REMINDER_SETTINGS, ...stored };
    } catch {
        return { ...DEFAULT_REMINDER_SETTINGS };
    }
}

export async function setQuizReminderSettings(settings: QuizReminderSettings): Promise<boolean> {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    if (!settings.enabled && isNative()) {
        await cancelPendingQuizReminders();
        return true;
    }
    return enqueueReminderSync(settings.enabled);
}

export async function getQuizReminderPermission(): Promise<string> {
    if (!isNative()) return 'unavailable';
    const permission = await LocalNotifications.checkPermissions();
    return permission.display;
}

function reminderExtra(kind: QuizReminderExtra['kind'], day: Date): QuizReminderExtra {
    return {
        quizReminder: true,
        kind,
        dateKey: dateKey(day),
        targetPath: '/category',
    };
}

function isQuizReminderExtra(value: unknown): value is QuizReminderExtra {
    return typeof value === 'object' && value !== null && 'quizReminder' in value && value.quizReminder === true;
}

async function hasNotificationPermission(requestIfNeeded: boolean): Promise<boolean> {
    let permission = await LocalNotifications.checkPermissions();
    if (
        requestIfNeeded &&
        (permission.display === 'prompt' || permission.display === 'prompt-with-rationale')
    ) {
        permission = await LocalNotifications.requestPermissions();
    }
    return permission.display === 'granted';
}

async function prepareAndroidChannel(): Promise<void> {
    if (Capacitor.getPlatform() !== 'android') return;

    await LocalNotifications.createChannel({
        id: CHANNEL_ID,
        name: 'Quiz reminders',
        description: 'Daily reminders to complete a quiz',
        importance: 4,
        visibility: 1,
        vibration: true,
    });
}

function buildDailyNotifications(now: Date, progress: DailyQuizProgress): LocalNotificationSchema[] {
    const notifications: LocalNotificationSchema[] = [];
    const today = startOfDay(now);

    const settings = getQuizReminderSettings();
    const [configuredHour, configuredMinute] = settings.firstReminderTime.split(':').map(Number);
    const reminderHour = Number.isFinite(configuredHour) ? Math.min(21, Math.max(6, configuredHour)) : 18;
    const reminderMinute = Number.isFinite(configuredMinute) ? Math.min(59, Math.max(0, configuredMinute)) : 0;
    const slots = [0, 2, 4]
        .map((offset, index) => ({
            hour: reminderHour + offset,
            minute: reminderMinute,
            title: index === 0 ? "Time for today's quiz" : index === 1 ? 'Your daily quiz is waiting' : 'One last quiz reminder',
            body: index === 0 ? 'Keep your knowledge fresh by completing at least one quiz today.' : index === 1 ? 'A quick quiz now will help that knowledge stick.' : "There is still time to complete today's quiz.",
        }))
        .filter((slot) => slot.hour < 24);

    for (let dayOffset = 0; dayOffset < DAYS_TO_SCHEDULE; dayOffset += 1) {
        const day = addDays(today, dayOffset);
        const isToday = dayOffset === 0;

        if (isToday && progress.completedQuizzes > 0) continue;

        slots.forEach((slot, slotIndex) => {
            const at = new Date(
                day.getFullYear(),
                day.getMonth(),
                day.getDate(),
                slot.hour,
                slot.minute,
            );
            if (at <= now) return;

            notifications.push({
                id: notificationId(day, slotIndex),
                title: slot.title,
                body: slot.body,
                schedule: { at, allowWhileIdle: true },
                channelId: CHANNEL_ID,
                autoCancel: true,
                extra: reminderExtra('daily', day),
            });
        });
    }

    return notifications;
}

function buildPendingFollowUp(now: Date, progress: DailyQuizProgress): LocalNotificationSchema | null {
    if (!getQuizReminderSettings().askForAnother) return null;
    if (!progress.followUpScheduled || !progress.followUpAt) return null;

    const at = new Date(progress.followUpAt);
    if (Number.isNaN(at.getTime()) || at <= now) return null;

    return {
        id: notificationId(at, 9),
        title: 'Want to do another quiz?',
        body: "You completed today's goal. Fancy one more while you're on a roll?",
        schedule: { at, allowWhileIdle: true },
        channelId: CHANNEL_ID,
        autoCancel: true,
        extra: reminderExtra('follow-up', at),
    };
}

async function cancelPendingQuizReminders(): Promise<void> {
    const pending = await LocalNotifications.getPending();
    const quizReminders = pending.notifications
        .filter((notification) => isQuizReminderExtra(notification.extra))
        .map(({ id }) => ({ id }));

    if (quizReminders.length > 0) {
        await LocalNotifications.cancel({ notifications: quizReminders });
    }
}

async function removeDeliveredQuizReminders(): Promise<void> {
    const delivered = await LocalNotifications.getDeliveredNotifications();
    const quizReminders = delivered.notifications.filter((notification) =>
        isQuizReminderExtra(notification.data ?? notification.extra),
    );

    if (quizReminders.length > 0) {
        await LocalNotifications.removeDeliveredNotifications({ notifications: quizReminders });
    }
}

async function syncQuizReminders(requestPermission: boolean): Promise<boolean> {
    if (!isNative()) return false;
    if (!getQuizReminderSettings().enabled) {
        await cancelPendingQuizReminders();
        markReminderSyncCurrent();
        return true;
    }
    if (!(await hasNotificationPermission(requestPermission))) return false;

    await prepareAndroidChannel();
    await cancelPendingQuizReminders();

    const now = new Date();
    const progress = loadProgress(now);
    const mostRecentProgress = loadStoredProgress() ?? progress;
    const notifications = buildDailyNotifications(now, progress);
    const followUp = buildPendingFollowUp(now, mostRecentProgress);
    if (followUp) notifications.push(followUp);

    if (notifications.length > 0) {
        await LocalNotifications.schedule({ notifications });
    }
    markReminderSyncCurrent();
    return true;
}

let syncQueue: Promise<void> = Promise.resolve();

function enqueueReminderSync(requestPermission: boolean): Promise<boolean> {
    const operation = syncQueue.then(() => syncQuizReminders(requestPermission));
    syncQueue = operation.then(
        () => undefined,
        () => undefined,
    );
    return operation;
}

let initializationPromise: Promise<boolean> | null = null;

export function initializeQuizReminders(): Promise<boolean> {
    if (isReminderSyncCurrent()) return Promise.resolve(true);

    if (!initializationPromise) {
        initializationPromise = enqueueReminderSync(false)
            .catch((error) => {
                console.error('Could not initialize quiz reminders:', error);
                return false;
            })
            .finally(() => {
                initializationPromise = null;
            });
    }
    return initializationPromise;
}

export async function refreshQuizReminders(): Promise<void> {
    try {
        await initializeQuizReminders();
    } catch (error) {
        console.error('Could not refresh quiz reminders:', error);
    }
}

export async function recordQuizCompleted(): Promise<void> {
    const now = new Date();
    const progress = loadProgress(now);
    const isFirstCompletionToday = progress.completedQuizzes === 0;

    progress.completedQuizzes += 1;
    if (isFirstCompletionToday && getQuizReminderSettings().askForAnother) {
        progress.followUpScheduled = true;
        progress.followUpAt = new Date(now.getTime() + FOLLOW_UP_DELAY_MS).toISOString();
    }
    saveProgress(progress);

    if (!isNative()) return;

    try {
        await removeDeliveredQuizReminders();
        if (isFirstCompletionToday) {
            await enqueueReminderSync(false);
        }
    } catch (error) {
        console.error('Could not update quiz reminders after completion:', error);
    }
}

export function addQuizReminderActionListener(onOpenQuizzes: () => void): Promise<PluginListenerHandle | null> {
    if (!isNative()) return Promise.resolve(null);

    return LocalNotifications.addListener('localNotificationActionPerformed', (action) => {
        if (isQuizReminderExtra(action.notification.extra)) {
            onOpenQuizzes();
        }
    });
}
