let colCount = 5;
let rowCount = 5;
let rowSpace = 20;
// let colSpace = 50;
let canX = 500;
let canY = 500;
let xSize = canX / colCount;
let ySize = canY / rowCount;
let x = [];
let y = [];
const boxColors = ["#6F91A0", "#E9E8DE", "#C7B38A", "#718273", "#3C5F6A"];

function setup() {
    // background('#D5B851');
    frameRate(2);
    createCanvas(canX, canY, WEBGL);

    for (i = 0; i <= colCount; i++) {
        for (j = 0; j <= rowCount; j++) {
            x[i] = i * xSize+20;
            y[j] = j * ySize+20;
        }
    }
    let brushSet = brush.box();
    console.log(y);
}

function draw() {
    for (i = 0; i < colCount; i++) {
        for (j = 0; j < rowCount; j++) {
            // var colorChoice = random(0,4);
            // colorChoice = round(colorChoice);
            fill(boxColors[0]);
            noStroke();
            // rect(x[i], y[j], x[i + 1], y[j + 1]);
            ellipse(x[i], y[j], 12);
            noLoop();
        }
    }
}