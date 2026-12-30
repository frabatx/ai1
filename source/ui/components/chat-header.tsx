import React from 'react';
import {Box, Text, useWindowSize} from 'ink';
import type {ConnectionStatus, Folder} from '../../chat/connector.js';
import type {Thread} from '../../chat/types.js';
import {truncateText} from '../../utils/text-utils.js';
import type {SearchMode} from '../hooks/use-chat-search.js';

const connectionLabels: Record<
	ConnectionStatus,
	{label: string; color: string}
> = {
	connected: {label: 'Live', color: 'green'},
	connecting: {label: 'Connecting', color: 'yellow'},
	disconnected: {label: 'Offline', color: 'yellow'},
	error: {label: 'Offline', color: 'red'},
};

type RowProperties = {
	readonly children: React.ReactNode;
	/** New messages in other chats, or where the list is */
	readonly detail?: React.ReactNode;
	readonly status: ConnectionStatus;
};

function Row({children, detail, status}: RowProperties) {
	const {label, color} = connectionLabels[status];
	return (
		<Box width="100%" height={1} flexShrink={0} columnGap={3} paddingRight={1}>
			<Box flexGrow={1} flexShrink={1} flexBasis={0} overflow="hidden">
				{children}
			</Box>
			{detail && <Box flexShrink={0}>{detail}</Box>}
			<Box flexShrink={0}>
				<Text color={color}>{label}</Text>
			</Box>
		</Box>
	);
}

export type FolderSummary = Folder & {
	/** Chats to read among the loaded ones; missing until the folder is */
	readonly unread?: number;
	readonly hasMore?: boolean;
};

/** `[1 Primary 3+]   2 General 1   3 Requests ?` */
function FolderTabs({
	folders,
	current,
}: {
	readonly folders: FolderSummary[];
	readonly current: string;
}) {
	const {columns} = useWindowSize();
	return (
		<Text wrap="truncate">
			{folders.map(({id, label: name, unread, hasMore}, index) => {
				const isCurrent = id === current;
				const count =
					unread === undefined
						? ' ?'
						: unread > 0
							? ` ${unread}${hasMore ? '+' : ''}`
							: '';
				const label = `${index + 1} ${name}${count}`;
				const gap = index === 0 ? '' : columns < 70 ? ' ' : '  ';
				return (
					<Text key={id} bold={isCurrent} dimColor={!isCurrent}>
						{gap}
						{isCurrent ? `[${label}]` : ` ${label} `}
					</Text>
				);
			})}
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

type ChatHeaderProperties = {
	readonly status: ConnectionStatus;
	readonly searchMode?: SearchMode;
	/** The open chat; without it the list is on screen */
	readonly thread?: Thread;
	/** The latest is the last one */
	readonly notices: readonly Notice[];
	/** Something arrived while reading older messages */
	readonly hasNewBelow: boolean;
	readonly folders: FolderSummary[];
	readonly folder: string;
	/** Chats loaded, the first one on screen and how many fit */
	readonly total: number;
	readonly offset: number;
	readonly rows?: number;
};

/** First rows of the screen: where you are, what is new, the connection. */
export default function ChatHeader({
	status,
	searchMode,
	thread,
	notices,
	hasNewBelow,
	folders,
	folder,
	total,
	offset,
	rows = total,
}: ChatHeaderProperties) {
	const {columns} = useWindowSize();
	const hasMore = folders.find(({id}) => id === folder)?.hasMore;
	const news = thread && getNews(notices, hasNewBelow);
	const position = total > 0 && columns >= 70 && (
		<Text dimColor>
			{offset + 1}-{Math.min(total, offset + rows)} of {total}
			{hasMore ? '+' : ''}
		</Text>
	);
	const tabs = <FolderTabs current={folder} folders={folders} />;

	if (searchMode) {
		return (
			<Row status={status}>
				<Text bold>
					{searchMode === 'chats' ? 'Search chats' : 'Search people'}
				</Text>
			</Row>
		);
	}

	if (!thread) {
		return (
			<Row status={status} detail={position}>
				{tabs}
			</Row>
		);
	}

	return (
		<Row
			status={status}
			detail={
				news && (
					<Text bold color="green">
						{news}
					</Text>
				)
			}
		>
			<Text bold wrap="truncate">
				{thread.title}
				{thread.isRequest && <Text color="yellow"> (request)</Text>}
				{thread.muted && <Text dimColor> (muted)</Text>}
			</Text>
		</Row>
	);
}
