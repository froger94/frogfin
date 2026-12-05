import { t } from "i18next";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  ScrollView,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "@/components/Button";
import { Input } from "@/components/common/Input";
import { Text } from "@/components/common/Text";
import {
  FROGFIN_MIN_PASSWORD_LENGTH,
  FROGFIN_SIGNUP_POLL_MS,
} from "@/constants/Frogfin";
import useRouter from "@/hooks/useAppRouter";
import { apiAtom, useJellyfin } from "@/providers/JellyfinProvider";
import { frogfinBrokerUrl } from "@/utils/frogfin/broker";
import {
  completeSignup,
  fetchSignupStatus,
  loadPendingSignup,
  type PendingSignup,
  requestAccount,
  type SignupStatus,
  savePendingSignup,
} from "@/utils/frogfin/signup";

const errorText = (e: unknown) =>
  e instanceof Error ? e.message : t("login.an_unexpected_error_occurred");

/**
 * Frogfin fork: ask the broker for a Jellyfin account, wait for an admin to
 * approve it, then choose a password and sign in. The request is kept on the
 * device, so leaving the screen or the app does not lose it.
 */
export const FrogfinSignUp: React.FC = () => {
  const api = useAtomValue(apiAtom);
  const { login } = useJellyfin();
  const router = useRouter();

  const [signup, setSignup] = useState<PendingSignup | undefined>(
    loadPendingSignup,
  );
  const [status, setStatus] = useState<SignupStatus>("pending");
  const [busy, setBusy] = useState(false);

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [note, setNote] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");

  const forget = useCallback(() => {
    savePendingSignup(undefined);
    setSignup(undefined);
    setStatus("pending");
    setPassword("");
    setConfirm("");
  }, []);

  const check = useCallback(async (current: PendingSignup) => {
    try {
      setStatus(await fetchSignupStatus(current));
    } catch (e) {
      // A request the broker no longer knows (a new database, another server)
      // can never be finished: start again rather than wait forever.
      if ((e as { status?: number }).status === 404) forget();
    }
  }, []);

  // Checks at once, then on an interval while waiting. Delayed timers pause
  // in the background on Android, which is fine: nobody is looking then.
  useEffect(() => {
    if (!signup || status !== "pending") return;
    void check(signup);
    const timer = setInterval(() => void check(signup), FROGFIN_SIGNUP_POLL_MS);
    return () => clearInterval(timer);
  }, [signup, status]);

  const send = async () => {
    Keyboard.dismiss();
    setBusy(true);
    try {
      const created = await requestAccount(frogfinBrokerUrl(api?.basePath), {
        username: username.trim(),
        displayName: displayName.trim(),
        note: note.trim(),
      });
      savePendingSignup(created);
      setStatus("pending");
      setSignup(created);
    } catch (e) {
      Alert.alert(t("frogfin_signup.error_title"), errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    if (!signup) return;
    Keyboard.dismiss();
    if (password.length < FROGFIN_MIN_PASSWORD_LENGTH) {
      Alert.alert(
        t("frogfin_signup.error_title"),
        t("frogfin_signup.password_too_short", {
          count: FROGFIN_MIN_PASSWORD_LENGTH,
        }),
      );
      return;
    }
    if (password !== confirm) {
      Alert.alert(
        t("frogfin_signup.error_title"),
        t("frogfin_signup.passwords_differ"),
      );
      return;
    }
    setBusy(true);
    try {
      await completeSignup(signup, password);
    } catch (e) {
      setBusy(false);
      Alert.alert(t("frogfin_signup.error_title"), errorText(e));
      return;
    }
    // The account exists now: whatever happens next, the request is done.
    savePendingSignup(undefined);
    try {
      // Signed in, the protected-route guard takes the user to Home.
      await login(signup.username, password, "");
    } catch {
      setBusy(false);
      setSignup(undefined);
      Alert.alert(
        t("frogfin_signup.error_title"),
        t("frogfin_signup.signed_up_sign_in_failed"),
      );
      router.back();
    }
  };

  const body = () => {
    if (!signup) {
      return (
        <>
          <Text className='text-2xl font-bold'>
            {t("frogfin_signup.title")}
          </Text>
          <Text className='text-neutral-400'>{t("frogfin_signup.intro")}</Text>
          <Input
            testID='signup-username'
            placeholder={t("frogfin_signup.username_placeholder")}
            value={username}
            onChangeText={setUsername}
            autoCapitalize='none'
            autoCorrect={false}
            textContentType='username'
            maxLength={32}
          />
          <Input
            testID='signup-display-name'
            placeholder={t("frogfin_signup.display_name_placeholder")}
            value={displayName}
            onChangeText={setDisplayName}
            maxLength={60}
          />
          <Input
            testID='signup-note'
            placeholder={t("frogfin_signup.note_placeholder")}
            value={note}
            onChangeText={setNote}
            maxLength={300}
          />
          <Button
            testID='signup-send'
            onPress={send}
            loading={busy}
            disabled={busy || username.trim().length < 3}
          >
            {t("frogfin_signup.send_button")}
          </Button>
        </>
      );
    }

    if (status === "approved") {
      return (
        <>
          <Text className='text-2xl font-bold'>
            {t("frogfin_signup.approved_title")}
          </Text>
          <Text className='text-neutral-400'>
            {t("frogfin_signup.approved_text", { username: signup.username })}
          </Text>
          <Input
            testID='signup-password'
            placeholder={t("frogfin_signup.password_placeholder")}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize='none'
            textContentType='newPassword'
            maxLength={500}
          />
          <Input
            testID='signup-confirm'
            placeholder={t("frogfin_signup.confirm_placeholder")}
            value={confirm}
            onChangeText={setConfirm}
            secureTextEntry
            autoCapitalize='none'
            textContentType='newPassword'
            maxLength={500}
          />
          <Button
            testID='signup-finish'
            onPress={finish}
            loading={busy}
            disabled={busy || !password}
          >
            {t("frogfin_signup.finish_button")}
          </Button>
        </>
      );
    }

    if (status === "denied" || status === "expired") {
      return (
        <>
          <Text className='text-2xl font-bold'>
            {t(`frogfin_signup.${status}_title`)}
          </Text>
          <Text className='text-neutral-400'>
            {t(`frogfin_signup.${status}_text`, { username: signup.username })}
          </Text>
          <Button onPress={forget}>{t("frogfin_signup.start_over")}</Button>
        </>
      );
    }

    return (
      <>
        <Text className='text-2xl font-bold'>
          {t("frogfin_signup.pending_title")}
        </Text>
        <Text className='text-neutral-400'>
          {t("frogfin_signup.pending_text", { username: signup.username })}
        </Text>
        <Button
          onPress={async () => {
            setBusy(true);
            await check(signup);
            setBusy(false);
          }}
          loading={busy}
        >
          {t("frogfin_signup.check_now")}
        </Button>
        <TouchableOpacity onPress={forget} className='py-3 items-center'>
          <Text className='text-purple-600'>
            {t("frogfin_signup.cancel_request")}
          </Text>
        </TouchableOpacity>
      </>
    );
  };

  return (
    <SafeAreaView style={{ flex: 1, paddingBottom: 16 }}>
      <KeyboardAvoidingView
        // Padding on Android too: edge to edge, the window does not resize for
        // the keyboard, and the note field and send button sat under it.
        behavior='padding'
        style={{ flex: 1 }}
      >
        <ScrollView
          contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
          keyboardShouldPersistTaps='handled'
        >
          <View className='flex flex-col px-4 w-full' style={{ gap: 12 }}>
            {body()}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
};
