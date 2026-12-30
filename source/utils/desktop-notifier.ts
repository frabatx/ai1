import notifier from 'node-notifier';
import {ConfigManager} from '../config.js';
import {describeError} from './error-text.js';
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
	const config = ConfigManager.getInstance();
	if (!config.get<boolean>('notifications.desktop', false)) {
		return;
	}

	const soundEnabled = config.get<boolean>('notifications.sound', false);
	notifier.notify(
		{
			title,
			message,
			sound: soundEnabled,
		},
		error => {
			if (error) {
				// It has the text of the message in it
				logger.error(`Notification not shown: ${describeError(error)}`);
			}
		},
	);
}
