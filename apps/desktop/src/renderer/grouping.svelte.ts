const KEY = "grouped";

/** Whether lists show what their content belongs to, if its type says so. It stays until the user changes it. */
class Grouping {
  #isOn = $state(localStorage.getItem(KEY) !== null);

  get isOn(): boolean {
    return this.#isOn;
  }
  set isOn(value: boolean) {
    this.#isOn = value;
    if (value) localStorage.setItem(KEY, "true");
    else localStorage.removeItem(KEY);
  }
}

export const grouping = new Grouping();
