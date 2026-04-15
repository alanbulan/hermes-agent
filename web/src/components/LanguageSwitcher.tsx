import { GlobalOutlined } from "@ant-design/icons";
import { Button, Dropdown } from "antd";
import { useI18n } from "@/i18n/context";

export function LanguageSwitcher() {
  const { locale, setLocale } = useI18n();

  return (
    <Dropdown
      menu={{
        selectable: true,
        selectedKeys: [locale],
        items: [
          { key: "zh", label: "简体中文", onClick: () => setLocale("zh") },
          { key: "en", label: "English", onClick: () => setLocale("en") },
        ],
      }}
      trigger={["click"]}
    >
      <Button icon={<GlobalOutlined />}>{locale === "zh" ? "中文" : "EN"}</Button>
    </Dropdown>
  );
}
