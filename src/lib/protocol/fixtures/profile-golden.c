/* Golden analog_matrix_profile_t bytes for analog.test.ts, built with the firmware's own struct definitions:
 * arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -I<qmk>/keyboards/keychron/common/analog_matrix -c profile-golden.c
 * arm-none-eabi-objcopy -O binary -j .golden profile-golden.o out.bin  (hex of out.bin = profile-golden.hex)
 */
#include <string.h>
#define MATRIX_ROWS 6
#define MATRIX_COLS 16
#include "analog_matrix_eeconfig.h"
#include "analog_matrix_type.h"
__attribute__((section(".golden"))) const analog_matrix_profile_t P = {
    .global = {.mode = 2, .act_pt = 20, .rpd_trig_sen = 4, .rpd_trig_sen_deact = 5},
    .key_config = {[2][2] = {.mode = 3, .act_pt = 15, .rpd_trig_sen = 1, .rpd_trig_sen_deact = 2},
                   [3][1] = {.mode = 1, .act_pt = 39, .rpd_trig_sen = 63, .rpd_trig_sen_deact = 33, .adv_mode = 3, .okmc_idx = 7},
                   [5][6] = {.adv_mode = 4, .js_axis = 13}},
    .okmc = {[7] = {.travel = {.shallow_act = 10, .shallow_deact = 9, .deep_act = 35, .deep_deact = 33},
                    .keycode = {0x0004, 0, 0, 0x7e0b},
                    .action = {[0] = {.shallow_act = 2, .shallow_deact = 1, .deep_act = 6, .deep_deact = 7}}}},
    .socd = {[19] = {.key_1_row = 3, .key_1_col = 1, .key_2_row = 3, .key_2_col = 3, .type = 3}},
    .name = "Gaming",
    .crc16 = 0xBEEF,
};
