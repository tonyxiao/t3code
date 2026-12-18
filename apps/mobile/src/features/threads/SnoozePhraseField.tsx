import { MAX_SNOOZE_PHRASE_LENGTH } from "@t3tools/contracts/server";
import { useGT } from "gt-react-native";
import { AppTextInput } from "../../components/ui/AppText";

export function SnoozePhraseField(props: {
  readonly text: string;
  readonly setText: (text: string) => void;
  readonly pending: boolean;
  readonly submit: () => void;
}) {
  const gt = useGT();
  return (
    <AppTextInput
      accessibilityLabel={gt`Wake time`}
      placeholder={gt`e.g. tomorrow at 9am`}
      value={props.text}
      onChangeText={props.setText}
      editable={!props.pending}
      maxLength={MAX_SNOOZE_PHRASE_LENGTH}
      autoCapitalize="none"
      autoCorrect={false}
      returnKeyType="done"
      onSubmitEditing={props.submit}
    />
  );
}
