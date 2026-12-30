import React from 'react';
import {Box, Text, useWindowSize} from 'ink';
import type {InboxFolder, Thread} from '../../types/instagram.js';
import type {RealtimeStatus} from '../../client.js';
import {truncateText} from '../../utils/text-utils.js';
import StatusBar from './status-bar.js';

const connectionLabels: Record<RealtimeStatus, {label: string; color: string}> =
	{
		connected: {label: 'Live', color: 'green'},
		connecting: {label: 'Connecting', color: 'yellow'},
		disconnected: {label: 'Offline', color: 'yellow'},
		error: {label: 'Offline', color: 'red'},
	};

type CompactRowProperties = {
	readonly children: React.ReactNode;
	/** New messages in other chats, or where the list is */
	readonly detail?: React.ReactNode;
	readonly realtimeStatus: RealtimeStatus;
};

function CompactRow({children, detail, realtimeStatus}: CompactRowProperties) {
	const {label, color} = connectionLabels[realtimeStatus];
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

const folderLabels: Record<InboxFolder, string> = {
	primary: 'Primary',
	general: 'General',
	requests: 'Requests',
};

export type FolderSummary = {
	readonly folder: InboxFolder;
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
	readonly current: InboxFolder;
}) {
	const {columns} = useWindowSize();
	return (
		<Text wrap="truncate">
			{folders.map(({folder, unread, hasMore}, index) => {
				const isCurrent = folder === current;
				const count =
					unread === undefined
						? ' ?'
						: unread > 0
							? ` ${unread}${hasMore ? '+' : ''}`
							: '';
				const label = `${index + 1} ${folderLabels[folder]}${count}`;
				const gap = index === 0 ? '' : columns < 70 ? ' ' : '  ';
				return (
					<Text key={folder} bold={isCurrent} dimColor={!isCurrent}>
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
	readonly isCompact: boolean;
	readonly realtimeStatus: RealtimeStatus;
	readonly searchMode?: 'username' | 'title';
	/** The open chat; without it the list is on screen */
	readonly thread?: Thread;
	/** The latest is the last one */
	readonly notices: readonly Notice[];
	/** Something arrived while reading older messages */
	readonly hasNewBelow: boolean;
	readonly folders: FolderSummary[];
	readonly folder: InboxFolder;
	/** Chats loaded, the first one on screen and how many fit */
	readonly total: number;
	readonly offset: number;
	readonly rows?: number;
	readonly isLoading: boolean;
	readonly error?: string;
};

/** First rows of the screen: where you are, what is new, the connection. */
export default function ChatHeader({
	isCompact,
	realtimeStatus,
	searchMode,
	thread,
	notices,
	hasNewBelow,
	folders,
	folder,
	total,
	offset,
	rows = total,
	isLoading,
	error,
}: ChatHeaderProperties) {
	const {columns} = useWindowSize();
	const hasMore = folders.find(({folder: name}) => name === folder)?.hasMore;
	const news = thread && getNews(notices, hasNewBelow);
	const position = total > 0 && columns >= 70 && (
		<Text dimColor>
			{offset + 1}-{Math.min(total, offset + rows)} of {total}
			{hasMore ? '+' : ''}
		</Text>
	);
	const tabs = <FolderTabs current={folder} folders={folders} />;

	if (!isCompact) {
		return (
			<>
				<StatusBar
					isLoading={isLoading}
					error={error}
					currentView={thread ? 'chat' : 'threads'}
					currentThread={thread}
					realtimeStatus={realtimeStatus}
					searchMode={searchMode}
					news={news}
				/>
				{!thread && !searchMode && (
					<Box
						paddingX={1}
						height={1}
						flexShrink={0}
						justifyContent="space-between"
					>
						{tabs}
						{position}
					</Box>
				)}
			</>
		);
	}

	if (searchMode) {
		return (
			<CompactRow realtimeStatus={realtimeStatus}>
				<Text bold>
					{searchMode === 'title' ? 'Search chats' : 'Search people'}
				</Text>
			</CompactRow>
		);
	}

	if (!thread) {
		return (
			<CompactRow realtimeStatus={realtimeStatus} detail={position}>
				{tabs}
			</CompactRow>
		);
	}

	return (
		<CompactRow
			realtimeStatus={realtimeStatus}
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
		</CompactRow>
	);
}
