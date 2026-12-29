import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ModalBackdrop } from './ModalBackdrop';
import { AppText as Text } from './AppText';
import { FinishReadingSheetStyles as styles } from '@styles';
import { displayReadingAng } from '../utils/readingAng';
import { asLocalDateTime, isValidDateTime } from '../utils/dateTime';

interface Props {
  visible: boolean;
  /**
   * Who finished, when this device was only watching.
   *
   * Present turns the sheet from a question into an announcement: a follower
   * has nothing to confirm — the turn is already over — so it reports what
   * happened and shows them out rather than offering a decision.
   */
  finishedBy?: string | null;
  /** Where the turn began, from the session — not from this device's memory. */
  startAng: number;
  /** Where the reader is now. */
  currentAng: number;
  /** When the turn began, so the reading can be reported as a stretch of time. */
  startedAt?: string | null;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * How long the turn has run, in the words somebody would use.
 *
 * Rounded to the minute and never below one: a turn that lasted forty seconds
 * reading as "0 min" makes the whole summary look broken, and nobody reads for
 * zero minutes.
 */
const FADE_MS = 160;

const durationLabel = (startedAt: string | null | undefined): string | null => {
  if (!startedAt) {
    return null;
  }
  if (!isValidDateTime(startedAt)) {
    return null;
  }
  const minutes = Math.max(1, Math.round(asLocalDateTime().diff(startedAt, 'minute', true)));
  if (minutes < 60) {
    return `in ${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `in ${hours} hr` : `in ${hours} hr ${rest} min`;
};

/**
 * Confirming the end of a turn.
 *
 * Asked rather than assumed. Ending a turn is not just leaving a screen — it
 * releases the reading to the rest of the group and writes the position
 * everybody else will follow from. Backing out of a page by accident should not
 * do that, so the way out is a decision with a way back.
 *
 * It also reports the turn back to the reader, which is the only moment that
 * information exists in one place: where they began, where they reached, and
 * how much that was.
 */
export const FinishReadingSheet = ({
  visible,
  startAng,
  currentAng,
  startedAt,
  finishedBy = null,
  busy = false,
  onConfirm,
  onCancel,
}: Props) => {
  const insets = useSafeAreaInsets();
  // The API stores 0 for an untouched path. It is Ang 1 to a reader, but the
  // raw 0 must remain on the live session for finish's concurrency check.
  const displayedStartAng = displayReadingAng(startAng);
  const angsRead = Math.max(0, currentAng - displayedStartAng);
  const duration = durationLabel(startedAt);
  const watching = finishedBy !== null;

  // The Modal's own fade took the blur with it, and a blur fading out reads as
  // a white veil over the reader for a moment after Cancel. So the fade is
  // ours: the backdrop leaves at once on close, only the card fades, and the
  // Modal stays up until that fade is done.
  const [mounted, setMounted] = useState(visible);
  // Starts hidden even when mounted open, so a sheet that appears with its
  // screen (the follower's "has finished" notice) still fades in.
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (visible) {
      setMounted(true);
    }
    const animation = Animated.timing(opacity, {
      toValue: visible ? 1 : 0,
      duration: FADE_MS,
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished && !visible) {
        setMounted(false);
      }
    });
    return () => animation.stop();
  }, [opacity, visible]);

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      // Android back during the fade-out must not cancel a second time.
      onRequestClose={visible ? onCancel : undefined}
    >
      {visible && (
        <Animated.View style={[StyleSheet.absoluteFill, { opacity }]}>
          <Pressable style={styles.backdrop} onPress={onCancel} accessibilityLabel="Close">
            <ModalBackdrop />
          </Pressable>
        </Animated.View>
      )}
      <Animated.View
        style={[
          styles.centre,
          {
            opacity,
            paddingTop: Math.max(insets.top, 24),
            paddingBottom: Math.max(insets.bottom, 24),
            paddingLeft: Math.max(insets.left, 24),
            paddingRight: Math.max(insets.right, 24),
          },
        ]}
        pointerEvents={visible ? 'box-none' : 'none'}
      >
        <View style={styles.card}>
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.content}
            showsVerticalScrollIndicator
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.tick}>
              <Text style={styles.tickMark}>✓</Text>
            </View>

            <Text style={styles.title}>
              {watching ? `${finishedBy} has finished reading` : 'Finish your reading?'}
            </Text>

            <Text style={styles.label}>{watching ? 'Started at Ang' : 'You started at Ang'}</Text>
            <Text style={styles.figure}>{displayedStartAng}</Text>

            <Text style={styles.label}>{watching ? 'Reached Ang' : 'You are at Ang'}</Text>
            <Text style={styles.figure}>{currentAng}</Text>

            <Text style={styles.label}>{watching ? 'They read' : 'You read'}</Text>
            <View style={styles.readRow}>
              <Text style={styles.readCount}>{angsRead}</Text>
              <View style={styles.readRule} />
              <View>
                <Text style={styles.readUnit}>{angsRead === 1 ? 'Ang' : 'Angs'}</Text>
                {duration !== null && <Text style={styles.readUnit}>{duration}</Text>}
              </View>
            </View>

            <TouchableOpacity
              style={[styles.confirm, busy && styles.disabled]}
              onPress={onConfirm}
              disabled={busy}
              accessibilityRole="button"
              accessibilityState={{ disabled: busy }}
            >
              {busy ? (
                <ActivityIndicator color="white" />
              ) : (
                <Text style={styles.confirmText}>{watching ? 'OK' : 'Finish & Log'}</Text>
              )}
            </TouchableOpacity>

            {/* A follower has nothing to decline — the turn ended without them. */}
            {!watching && (
              <TouchableOpacity onPress={onCancel} accessibilityRole="button" disabled={busy}>
                <Text style={styles.cancel}>Cancel</Text>
              </TouchableOpacity>
            )}
          </ScrollView>
        </View>
      </Animated.View>
    </Modal>
  );
};
