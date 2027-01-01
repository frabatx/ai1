import React from 'react';
import {Box, Text, useWindowSize} from 'ink';
import {formatChatText} from '../../utils/chat-settings.js';
import type {ConnectionStatus, ServiceInfo} from '../../chat/connector.js';
import type {Place, Tab} from '../../chat/tabs.js';
import type {Thread} from '../../chat/types.js';
import {formatTime} from '../../utils/dates.js';
import {truncateText} from '../../utils/text-utils.js';
import type {SearchMode} from '../hooks/use-chat-search.js';
import type {Connection} from '../hooks/use-connections.js';
import ServiceBadge from './service-badge.js';

// Below this the services that are not on screen are only two letters
const FULL_NAMES_COLUMNS = 100;

const statusLabels: Record<ConnectionStatus, {label: string; color: string}> = {
	connected: {label: 'Live', color: 'green'},
	connecting: {label: 'Connecting', color: 'yellow'},
	disconnected: {label: 'Offline', color: 'yellow'},
	error: {label: 'Offline', color: 'red'},
};

type ShownConnection = Connection & {readonly isDelayed?: boolean};

/** `Live`, or `TG Offline` for each one that is not as the others */
function Status({
	connections,
}: {
	readonly connections: readonly ShownConnection[];
}) {
	const labels = connections.map(({service, status, isDelayed}) => ({
		...(isDelayed && status === 'connected'
			? {label: 'Sync delayed', color: 'yellow'}
			: statusLabels[status]),
		service,
	}));
	const [first] = labels;
	if (labels.every(({label}) => label === first?.label)) {
		return <Text color={first?.color}>{first?.label}</Text>;
	}

	return (
		<Box columnGap={2}>
			{labels
				.filter(({label}) => label !== statusLabels.connected.label)
				.map(({service, label, color}) => (
					<Text key={service.id} color={color}>
						{service.shortName} {label}
					</Text>
				))}
		</Box>
	);
}

type RowProperties = {
	readonly children: React.ReactNode;
	/** New messages in other chats, or where the list is */
	readonly detail?: React.ReactNode;
	readonly connections: readonly ShownConnection[];
};

function Row({children, detail, connections}: RowProperties) {
	return (
		<Box width="100%" height={1} flexShrink={0} columnGap={3} paddingRight={1}>
			<Box flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
				{children}
			</Box>
			{detail && <Box flexShrink={0}>{detail}</Box>}
			<Box flexShrink={0}>
				<Status connections={connections} />
			</Box>
		</Box>
	);
}

/** What is known of the chats of a place */
export type PlaceSummary = {
	/** Chats to read among the loaded ones; missing until there are some */
	readonly unread?: number;
	readonly hasMore?: boolean;
};

const getCount = ({unread, hasMore}: PlaceSummary): string => {
	if (unread === undefined) return ' ?';
	return unread > 0 ? ` ${unread}${hasMore ? '+' : ''}` : '';
};

type TabBarProperties = {
	readonly tabs: readonly Tab[];
	readonly current: Place;
	readonly getSummary: (place: Place) => PlaceSummary;
};

/**
 * `[1 Primary 3+]   2 General 1   3 Requests ?`, or with more services
 * ` 1 All 5   2 Instagram [Primary 2]  General 1   3 TG 3`
 */
function TabBar({tabs, current, getSummary}: TabBarProperties) {
	const {columns} = useWindowSize();
	const gap = columns < 70 ? ' ' : '  ';
	return (
		<Text wrap="truncate">
			{tabs.map(({label, shortLabel, places}, index) => {
				const isCurrent = places.includes(current);
				const name =
					isCurrent || columns >= FULL_NAMES_COLUMNS ? label : shortLabel;
				const number = `${index + 1} ${name}`;
				const start = index === 0 ? '' : gap;
				if (isCurrent && places.length > 1) {
					return (
						<Text key={label}>
							{start} <Text bold>{number}</Text>{' '}
							{places.map(place => (
								<PlaceName
									key={place.id}
									isCurrent={place === current}
									text={`${place.label}${getCount(getSummary(place))}`}
								/>
							))}
						</Text>
					);
				}

				return (
					<Text key={label}>
						{start}
						<PlaceName
							isCurrent={isCurrent}
							text={`${number}${getCount(getSummary(places[0]!))}`}
						/>
					</Text>
				);
			})}
		</Text>
	);
}

function PlaceName({
	text,
	isCurrent,
}: {
	readonly text: string;
	readonly isCurrent: boolean;
}) {
	return (
		<Text bold={isCurrent} dimColor={!isCurrent}>
			{isCurrent ? `[${text}]` : ` ${text} `}
		</Text>
	);
}

/** New messages of a chat that is not the open one */
export type Notice = {readonly title: string; readonly count: number};

/** `New below, alice +2, 1 more` */
const getNews = (
	notices: readonly Notice[],
	hasNewBelow: boolean,
): string | undefined => {
	const latest = notices.at(-1);
	const news = [
		hasNewBelow ? 'New below' : undefined,
		latest && `${truncateText(latest.title, 20, '…')} +${latest.count}`,
		notices.length > 1 ? `${notices.length - 1} more` : undefined,
	].filter(Boolean);
	return news.length > 0 ? news.join(', ') : undefined;
};

type ChatHeaderProperties = TabBarProperties & {
	/** Of what is on screen */
	readonly connections: readonly ShownConnection[];
	readonly searchMode?: SearchMode;
	/** The open chat; without it the list is on screen */
	readonly thread?: Thread;
	readonly typing?: string;
	readonly sharingTyping?: boolean;
	readonly checkedAt?: number;
	/** Told when there are others: of the open chat, or where a search looks */
	readonly service?: ServiceInfo;
	/** The latest is the last one */
	readonly notices: readonly Notice[];
	/** Something arrived while reading older messages */
	readonly hasNewBelow: boolean;
	/** Chats loaded, whether there are more, the first one on screen and how many fit */
	readonly total: number;
	readonly hasMore: boolean;
	readonly offset: number;
	readonly rows?: number;
};

/** First row of the screen: where you are, what is new, the connection. */
export default function ChatHeader({
	connections,
	searchMode,
	thread,
	checkedAt,
	typing,
	sharingTyping,
	service,
	notices,
	hasNewBelow,
	total,
	hasMore,
	offset,
	rows = total,
	...tabs
}: ChatHeaderProperties) {
	const {columns} = useWindowSize();
	const news = thread && getNews(notices, hasNewBelow);
	const checked = checkedAt !== undefined && columns >= 60 && (
		<Text dimColor>Checked {formatTime(new Date(checkedAt))}</Text>
	);
	const position = total > 0 && columns >= 70 && (
		<Text dimColor>
			{offset + 1}-{Math.min(total, offset + rows)} of {total}
			{hasMore ? '+' : ''}
		</Text>
	);

	if (searchMode) {
		return (
			<Row connections={connections}>
				<Text bold>
					{searchMode === 'chats' ? 'Search chats' : 'Search people'}
					{service && ` on ${service.name}`}
				</Text>
			</Row>
		);
	}

	if (!thread) {
		return (
			<Row connections={connections} detail={position}>
				<TabBar {...tabs} />
			</Row>
		);
	}

	return (
		<Row
			connections={connections}
			detail={
				news ? (
					<Text bold color="green">
						{formatChatText(news)}
					</Text>
				) : (
					checked
				)
			}
		>
			<Box flexShrink={1}>
				<Text bold wrap="truncate">
					{service && (
						<>
							<ServiceBadge service={service} />{' '}
						</>
					)}
					{formatChatText(thread.title)}
					{thread.isRequest && <Text color="yellow"> (request)</Text>}
					{thread.muted && <Text dimColor> (muted)</Text>}
				</Text>
			</Box>
			{(typing !== undefined || sharingTyping) && (
				<Box flexShrink={0} maxWidth="75%">
					<Text bold wrap="truncate-start">
						{typing && <Text color="cyan"> {formatChatText(typing)}</Text>}
						{sharingTyping && <Text color="magenta"> · You are typing...</Text>}
					</Text>
				</Box>
			)}
		</Row>
	);
}
