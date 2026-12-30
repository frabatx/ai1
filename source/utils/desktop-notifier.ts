import notifier from 'node-notifier';
import {getAppSetting} from './app-settings.js';
import {createContextualLogger} from './logger.js';

const logger = createContextualLogger('DesktopNotifier');

type DesktopNotificationOptions = {
	readonly title: string;
	readonly message: string;
};

/**
 * Sends an OS-level desktop notification (e.g. via notify-send on Linux,
 * Notification Center on macOS, or toast on Windows).
 * No-op if the user has disabled `notifications.desktop` in their config.
 */
export function sendDesktopNotification({
	title,
	message,
}: DesktopNotificationOptions): void {
	if (!getAppSetting('notifications.desktop')) return;

	const sound = getAppSetting<boolean>('notifications.sound');
	notifier.notify({title, message, sound}, error => {
		if (error) {
			logger.error('Notification not shown', error);
		}
	});
}
