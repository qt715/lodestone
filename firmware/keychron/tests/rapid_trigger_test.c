/*
 * Host test for keyboards/keychron/common/analog_matrix/action_rapid_trigger.c with the Lodestone
 * patches applied. Drives the rapid trigger state machine with key travel sequences and checks the
 * reported pressed state, for both classic and continuous rapid trigger. Run via ../build.sh test.
 */
#include <stdio.h>
#include "analog_matrix.h"

bool rapid_trigger_action(analog_key_t *key);

static int  fails;
static bool continuous;

// mm -> firmware travel units (0.1 mm * TRAVEL_SCALE)
#define MM(x) ((uint8_t)((x) * 10 * TRAVEL_SCALE + 0.5))

// act and sen in 0.1 mm, as update_key_config() fills them in.
static void setup(analog_key_t *k, int act, int sen) {
    *k                   = (analog_key_t){0};
    k->mode              = AKM_RAPID;
    k->regular.actn_pt   = act * TRAVEL_SCALE;
    k->regular.deactn_pt = (act - 3 > 0 ? act - 3 : 0) * TRAVEL_SCALE;
    k->rpd_trig_sen      = sen * TRAVEL_SCALE;
    k->rpd_trig_sen_rls  = sen * TRAVEL_SCALE;
    k->continuous        = continuous;
}

static bool pressed(const analog_key_t *k) {
    return k->state == AKS_REGULAR_PRESSED || k->state == AKS_RAPID_PRESSED;
}

static void expect(const char *name, int act, int sen, const double *seq, const bool *want, int n) {
    analog_key_t k;
    setup(&k, act, sen);
    for (int i = 0; i < n; i++) {
        k.travel = MM(seq[i]);
        rapid_trigger_action(&k);
        if (pressed(&k) != want[i]) {
            printf("FAIL %s: %s, step %d (%.2f mm): got %d, want %d\n", continuous ? "continuous" : "classic", name, i, seq[i], pressed(&k), want[i]);
            fails++;
            return;
        }
    }
    printf("ok   %s: %s\n", continuous ? "continuous" : "classic", name);
}

#define L(...) {__VA_ARGS__}
#define T(name, act, sen, S, W)                                \
    do {                                                       \
        double s[] = S;                                        \
        bool   w[] = W;                                        \
        expect(name, act, sen, s, w, sizeof s / sizeof *s);    \
    } while (0)

int main(void) {
    for (int m = 0; m < 2; m++) {
        continuous = m;
        // Actuation 2.0 mm, sensitivity 0.2 mm throughout.
        if (continuous) {
            T("re-press above the actuation point", 20, 2, L(2.5, 1.5, 1.9, 1.0, 1.3), L(1, 0, 1, 0, 1));
            T("rapid trigger continues near the top until the top dead zone", 20, 2, L(3.0, 0.5, 0.8, 0.3, 0.6), L(1, 0, 1, 0, 1));
            T("full release resets to the actuation point", 20, 2, L(3.0, 0.05, 0.5, 1.5, 2.0), L(1, 0, 0, 0, 1));
            T("noise below the sensitivity is ignored", 20, 2, L(3.0, 1.0, 1.15, 1.1, 1.19), L(1, 0, 0, 0, 0));
        } else {
            T("re-press above the actuation point needs the actuation point", 20, 2, L(2.5, 1.5, 1.9, 2.0), L(1, 0, 0, 1));
            T("rapid trigger ends above the deactuation point", 20, 2, L(3.0, 1.6, 1.9, 2.1), L(1, 0, 0, 1));
        }
        T("deep rapid trigger", 20, 2, L(3.0, 2.7, 3.0, 2.7, 3.0), L(1, 0, 1, 0, 1));
        T("first press needs the actuation point", 20, 2, L(0.5, 1.0, 1.9, 2.0), L(0, 0, 0, 1));
        T("bottom dead zone holds the press", 20, 2, L(4.0, 3.75, 3.6, 3.5), L(1, 1, 1, 0));
    }
    return fails != 0;
}
